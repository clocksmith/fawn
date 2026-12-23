#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Doe contributors
"""Graphics interface source and actual SPIR-V developer checks, not GPU proof."""
from __future__ import annotations
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from test_cli import decode

CLI = Path(os.environ['DOE_COMPILER_CLI'])
VALIDATOR = Path(os.environ['SPIRV_VAL'])
ROOT = Path(__file__).resolve().parents[4]


class Stages(unittest.TestCase):
    def compile(self, source, error=None, overrides=None):
        with tempfile.TemporaryDirectory(prefix='doe-stages-') as directory:
            shader, target = Path(directory) / 'case.wgsl', Path(directory) / 'case.spv'
            shader.write_text(source)
            command = [str(CLI), '--shader-path', str(shader), '--out', str(target)]
            if overrides is not None:
                command.extend(['--mode', 'vulkan-compute-runtime', '--overrides', overrides])
            result = subprocess.run(command, capture_output=True, text=True)
            if error is not None:
                self.assertNotEqual(result.returncode, 0, source)
                self.assertIn(error, result.stderr)
                self.assertFalse(target.exists())
                return None
            self.assertEqual(result.returncode, 0, (source, result.stderr))
            valid = subprocess.run([str(VALIDATOR), '--target-env', 'vulkan1.1', str(target)],
                                   capture_output=True, text=True)
            self.assertEqual(valid.returncode, 0, (source, valid.stderr))
            return decode(target.read_bytes())

    def test_retained_vertex_sources(self):
        for relative in ['bench/kernels/draw_call_proxy_vertex.wgsl',
                         'bench/kernels/compilation-corpus/trivial_passthrough_vertex.wgsl']:
            code = self.compile((ROOT / relative).read_text())
            self.assertEqual([args[0] for op, args in code if op == 15], [0])
            self.assertFalse(any(op == 16 and args[1] == 17 for op, args in code))

    def test_mixed_entries_and_struct_values(self):
        code = self.compile('''
            struct Output { @builtin(position) position:vec4f,
                @location(7) @interpolate(flat) tag:u32, @location(2) color:vec3f }
            @vertex fn vertex(@location(1) point:vec4f,@builtin(instance_index) index:u32)->Output {
                return make(point,index); }
            fn make(p:vec4f,i:u32)->Output {return Output(p,i,vec3f(0.5));}
            @fragment fn fragment(input:Output)->@location(0) vec4f {return vec4f(input.color,1.0);}
            @compute @workgroup_size(2) fn compute(){}
        ''')
        self.assertEqual([args[0] for op, args in code if op == 15], [0, 4, 5])
        self.assertTrue(any(op == 16 and args[1] == 7 for op, args in code))
        self.assertEqual(sum(op == 16 and args[1] == 17 for op, args in code), 1)
        self.assertTrue(any(op == 62 for op, _ in code))
        self.assertTrue(any(op == 80 for op, _ in code))

    def test_fragment_builtins_and_sampling(self):
        code = self.compile('''
            struct Input { @builtin(front_facing) face:bool, @builtin(sample_index) index:u32,
                @builtin(sample_mask) mask:u32, @builtin(position) p:vec4f,
                @location(0) @interpolate(linear,sample) color:vec4f }
            struct Output { @builtin(frag_depth) depth:f32, @builtin(sample_mask) mask:u32,
                @location(0) color:vec4f }
            @fragment fn main(input:Input)->Output {
                if(input.face){return Output(input.p.z,input.mask,input.color);}
                return Output(0.5,input.index,vec4f(0.0)); }
        ''')
        self.assertIn(35, [args[0] for op, args in code if op == 17])
        self.assertTrue(any(op == 16 and args[1] == 12 for op, args in code))
        self.assertTrue(any(op == 28 for op, _ in code))
        self.assertTrue(any(op == 71 and args[1:] == (11, 20) for op, args in code))
        self.assertTrue(any(op == 71 and args[1] == 17 for op, args in code))

    def test_helper_signature_and_source_static_stage_closure(self):
        for bodies in [
            '@vertex fn vertex()->@builtin(position) vec4f{return make();} fn make()->vec4f{return vec4f(1.0);}',
            'fn make()->vec4f{return vec4f(1.0);} @vertex fn vertex()->@builtin(position) vec4f{return make();}'
        ]:
            self.compile(bodies)
        self.compile('''var<workgroup> group_value:u32; fn hidden()->bool{let x=group_value;return true;}
            @fragment fn main(){let skipped=false&&hidden();}''', 'restricted to compute')
        self.compile('''@group(0) @binding(0) var<storage,read_write> data:array<u32>;
            fn hidden()->bool{data[0]=1u;return true;}
            @vertex fn main()->@builtin(position) vec4f{let skipped=false&&hidden();return vec4f(1.0);}''',
            'writable storage resources')
        self.compile('''enable subgroups; fn hidden()->u32{return subgroupAdd(1u);}
            @vertex fn main()->@builtin(position) vec4f{return vec4f(1.0);let dead=hidden();}''',
            'not available in vertex')

    def test_interface_rejections_include_unused_siblings(self):
        valid = '@compute @workgroup_size(1) fn valid(){}'
        cases = [
            ('@vertex fn bad(){}', 'must return the position'),
            ('@vertex fn bad()->@builtin(position) vec3f{return vec3f(0.0);}', 'type is incorrect'),
            ('@fragment fn bad(@builtin(vertex_index) x:u32){}', 'stage and direction'),
            ('@fragment fn bad(@location(0) x:u32){}', 'explicit flat'),
            ('@fragment fn bad(@location(0) x:bool){}', 'must be numeric'),
            ('@fragment fn bad(@location(0) x:f32,@location(0) y:f32){}', 'duplicate builtin or location'),
            ('@fragment fn bad(@builtin(front_facing) x:bool,@builtin(front_facing) y:bool){}', 'duplicate builtin or location'),
            ('@fragment fn bad(@location(0) @interpolate(flat,center) x:f32){}', 'invalid interpolation'),
            ('@fragment fn bad()->@interpolate(flat) @builtin(frag_depth) f32{return 0.0;}', 'cannot have interpolation'),
            ('@fragment fn bad(@location(0) @invariant x:f32){}', 'invariant requires'),
            ('struct A{@location(0) x:f32} @fragment fn bad(@location(1) x:A){}', 'scalar or vector leaf'),
            ('struct A{x:f32} @fragment fn bad(x:A){}', 'missing builtin or location'),
            ('@fragment fn bad(@location(0) x:f32){let x=1.0;}', 'duplicates a binding'),
            ('@fragment @workgroup_size(1) fn bad(){}', 'one stage attribute'),
        ]
        for source, error in cases:
            with self.subTest(source=source):
                self.compile(valid + source, error)

    def test_interfaces_exceed_per_instruction_temporary_allowance(self):
        fields = '@builtin(position) p:vec4f,' + ','.join(
            f'@location({i}) v{i}:f32' for i in range(80))
        values = 'vec4f(0.0,0.0,0.0,1.0),' + ','.join('1.0' for _ in range(80))
        code = self.compile('struct O{' + fields + '}' +
            '@vertex fn vertex()->O{return O(' + values + ');}' +
            '@fragment fn fragment(input:O)->@location(0) vec4f{return vec4f(input.v79);}')
        entry_records = [args for op, args in code if op == 15]
        self.assertEqual(len(entry_records), 2)
        self.assertGreater(sum(op == 62 for op, _ in code), 64)

    def test_interpolation_invariant_and_dynamic_locations(self):
        code = self.compile('''const LOCATION=2u;
            struct O{@builtin(position) @invariant p:vec4f,
                @location(LOCATION+1u) @interpolate(flat,either) id:u32,
                @location(0) @interpolate(perspective,centroid) color:vec4f}
            @vertex fn main(@builtin(vertex_index) index:u32)->O{return O(vec4f(1.0),index,vec4f(0.5));}
        ''')
        self.assertTrue(any(op == 71 and args[1:] == (30, 3) for op, args in code))
        self.assertTrue(any(op == 71 and args[1:] == (18,) for op, args in code))
        self.assertTrue(any(op == 71 and args[1:] == (16,) for op, args in code))

    def test_interpolation_is_legal_and_ignored_outside_interstage_io(self):
        """WGSL 'interpolate': it "is only significant on user-defined vertex outputs and fragment inputs"."""
        code = self.compile('''struct In{@location(0) @interpolate(flat,either) a:vec4f,@location(1) @interpolate(linear,sample) b:u32}
            @vertex fn vertex(input:In,@location(2) @interpolate(perspective) c:vec2i)->@builtin(position) vec4f{
                return input.a+f32(input.b)+f32(c.x);}
            @fragment fn fragment()->@location(0) @interpolate(flat) vec4u{return vec4u(1);}''')
        interpolation = {14, 13, 16, 17}  # Flat, NoPerspective, Centroid, Sample
        self.assertFalse(any(op == 71 and args[1] in interpolation for op, args in code))

    def test_trailing_commas(self):
        code = self.compile('''struct S{@align(16,) a:u32,@size(32,) b:array<vec2<f32,>,2,>,c:atomic<u32,>}
            @id(3,) override N:u32=4u;
            @group(0,) @binding(1,) var<storage,read_write,> data:S;
            var<private,> scratch:mat2x2<f32,>;
            fn put(p:ptr<private,mat2x2<f32,>,>){*p=mat2x2<f32,>(vec2<f32,>(1.0),vec2f(2.0));}
            @compute @workgroup_size(2,) fn main(@builtin(local_invocation_index,) i:u32){
                var<function,> v=array<u32,2,>(i,N);put(&scratch);
                data.a=v[1]+bitcast<u32,>(scratch[1].y)+select(1u,2u,i<v[0],);}''', overrides='3=2')
        self.assertTrue(any(op == 71 and args[1:] == (33, 1) for op, args in code))  # Binding 1
        self.compile('''struct O{@builtin(position,) p:vec4f,@location(0,) @interpolate(flat,) id:u32,
                @location(1,) @interpolate(linear,center,) x:f32}
            @vertex fn main()->O{return O(vec4f(),1u,1.0);}''')
        entry = '@compute @workgroup_size(1) fn main(){}'
        for source in ['var<private> a:vec2<f32,,>;', 'var<private> a:vec2<,>;',
                       'struct S{@align(16,,) a:u32}', 'struct S{@size(,) a:u32}',
                       '@group(0,,) @binding(0) var<uniform> a:u32;',
                       'struct S{@location(0) @interpolate(flat,,) a:u32}']:
            with self.subTest(source=source):
                self.compile(source + entry, 'expected')

    def test_compute_builtins_in_structures_and_aliases(self):
        """WGSL 'Built-in Inputs and Outputs': a builtin may be a structure member."""
        code = self.compile('''alias V=vec3u;alias U=u32;
            struct I{@builtin(global_invocation_id,) g:V,@builtin(local_invocation_index) i:U,}
            struct K{@builtin(workgroup_id) w:vec3<u32>}
            alias J=I;
            @group(0) @binding(0) var<storage,read_write> b:array<u32>;
            fn sum(v:I)->u32{return v.g.x+v.i;}
            @compute @workgroup_size(4) fn main(@builtin(num_workgroups) n:vec3u,in:J,k:K){
                let c=in;var d=in;d.i+=1u;
                if(k.w.x==0u){workgroupBarrier();}
                b[c.i]=sum(in)+d.i+in.g[n.x]+k.w.y;}
            @compute @workgroup_size(2) fn other(k:K,@builtin(local_invocation_id) l:V){b[0]=k.w.z+l.x;}''')
        builtins = sorted(args[2] for op, args in code if op == 71 and args[1] == 11 and args[2] != 25)
        self.assertEqual(builtins, [24, 26, 26, 27, 28, 29])
        head = '@group(0) @binding(0) var<storage,read_write> b:array<u32>;'
        entry = '@compute @workgroup_size(4) fn main(in:I%s){b[0]=u32(%s);}'
        for member, rest, use, error in [
                ('g:vec3u', '', 'in.g.x', 'requires a compute builtin'),
                ('@location(0) g:vec3u', '', 'in.g.x', 'requires a compute builtin'),
                ('@builtin(vertex_index) g:u32', '', 'in.g', 'requires a compute builtin'),
                ('@builtin(global_invocation_id) g:vec3i', '', 'in.g.x', 'type is incorrect'),
                ('@builtin(local_invocation_index) g:vec3u', '', 'in.g.x', 'type is incorrect'),
                ('@builtin(subgroup_size) g:u32', '', 'in.g', 'require enable subgroups'),
                ('@builtin(workgroup_id) g:vec3u,@builtin(workgroup_id) h:vec3u', '', 'in.g.x', 'duplicate'),
                ('@builtin(workgroup_id) g:vec3u', ',@builtin(workgroup_id) h:vec3u', 'in.g.x', 'duplicate'),
                ('@builtin(workgroup_id) g:vec3u', ',@builtin(num_workgroups) in:vec3u', 'in.g.x', 'duplicate'),
                ('@builtin(workgroup_id) g:vec3u', '', 'in.h.x', 'unknown struct member')]:
            with self.subTest(member=member, rest=rest):
                self.compile(head + 'struct I{' + member + '}' + entry % (rest, use), error)
        self.compile('@compute @workgroup_size(4) fn main(g:vec3u){}', 'requires a compute builtin')
        self.compile('struct I{@builtin(global_invocation_id) g:vec3u}'
                     '@fragment fn main(in:I){}', 'unavailable for this entry stage')
        for declaration, use in [('struct I{@builtin(local_invocation_index) i:u32}', 'in.i'), ('alias I=u32;', 'in')]:
            attribute = '@builtin(local_invocation_index) ' if use == 'in' else ''
            self.compile(declaration + '@compute @workgroup_size(4) fn main(' + attribute + 'in:I){'
                         'if(' + use + '==0u){workgroupBarrier();}}', 'uniform')


if __name__ == '__main__':
    unittest.main()
