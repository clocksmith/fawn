#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Doe contributors
"""Resource-family developer tests: typed WGSL and actual SPIR-V, no GPU claims."""
from __future__ import annotations
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from test_cli import decode

CLI = Path(os.environ['DOE_COMPILER_CLI'])
VALIDATOR = Path(os.environ['SPIRV_VAL'])
ENTRY = '@compute @workgroup_size(1) fn main()'
FORMATS = {
    'rgba32float': (1, 'f32'), 'rgba16float': (2, 'f32'), 'r32float': (3, 'f32'),
    'rgba8unorm': (4, 'f32'), 'rgba8snorm': (5, 'f32'), 'rg32float': (6, 'f32'),
    'rgba32sint': (21, 'i32'), 'rgba16sint': (22, 'i32'), 'rgba8sint': (23, 'i32'),
    'r32sint': (24, 'i32'), 'rg32sint': (25, 'i32'), 'rgba32uint': (30, 'u32'),
    'rgba16uint': (31, 'u32'), 'rgba8uint': (32, 'u32'), 'r32uint': (33, 'u32'),
    'rg32uint': (35, 'u32'),
    'rg16float': (7, 'f32'), 'rg11b10ufloat': (8, 'f32'), 'r16float': (9, 'f32'),
    'rgba16unorm': (10, 'f32'), 'rgb10a2unorm': (11, 'f32'), 'rg16unorm': (12, 'f32'),
    'rg8unorm': (13, 'f32'), 'r16unorm': (14, 'f32'), 'r8unorm': (15, 'f32'),
    'rgba16snorm': (16, 'f32'), 'rg16snorm': (17, 'f32'), 'rg8snorm': (18, 'f32'),
    'r16snorm': (19, 'f32'), 'r8snorm': (20, 'f32'), 'rg16sint': (26, 'i32'),
    'rg8sint': (27, 'i32'), 'r16sint': (28, 'i32'), 'r8sint': (29, 'i32'),
    'rgb10a2uint': (34, 'u32'), 'rg16uint': (36, 'u32'), 'rg8uint': (37, 'u32'),
    'r16uint': (38, 'u32'), 'r8uint': (39, 'u32'),
}
# The formats SPIR-V allows with the Shader capability alone.
PLAIN_FORMATS = {1, 2, 3, 4, 5, 21, 22, 23, 24, 30, 31, 32, 33}


def texture(name, type_name, binding=0):
    return f'@group(0) @binding({binding}) var {name}:{type_name};'


class Images(unittest.TestCase):
    def compile(self, source, error=None):
        with tempfile.TemporaryDirectory(prefix='doe-images-') as directory:
            shader, target = Path(directory) / 'case.wgsl', Path(directory) / 'case.spv'
            shader.write_text(source)
            result = subprocess.run([str(CLI), '--shader-path', str(shader), '--out', str(target)],
                                    capture_output=True, text=True)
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

    def test_storage_formats_dimensions_and_access(self):
        for dimension, coordinate, layer in [('1d', '0i', ''), ('2d', 'vec2i(0)', ''),
                                             ('2d_array', 'vec2u(0)', ',1i'), ('3d', 'vec3u(0)', '')]:
            for name, (format_code, scalar) in FORMATS.items():
                with self.subTest(dimension=dimension, format=name):
                    declaration = texture('t', f'texture_storage_{dimension}<{name},read_write>')
                    code = self.compile(declaration + ENTRY + '{let x=textureLoad(t,' + coordinate + layer +
                        ');textureStore(t,' + coordinate + layer + f',vec4<{scalar}>(1));let n=textureDimensions(t);' + '}')
                    image = [args for op, args in code if op == 25]
                    self.assertEqual(len(image), 1)
                    self.assertEqual(image[0][-1], format_code)
                    self.assertTrue(any(op == 98 for op, _ in code))
                    self.assertTrue(any(op == 99 for op, _ in code))
                    capabilities = [args[0] for op, args in code if op == 17]
                    self.assertIn(50, capabilities)
                    self.assertEqual(49 in capabilities, format_code not in PLAIN_FORMATS)
                    self.assertNotIn(55, capabilities)
                    self.assertNotIn(56, capabilities)

    def test_stored_value_has_the_channel_type_of_the_format(self):
        values = {'vec4<f32>(1)': {'f32'}, 'vec4<i32>(1)': {'i32'}, 'vec4<u32>(1)': {'u32'},
                  'vec4(1)': {'f32', 'i32', 'u32'}, 'vec4(1.0)': {'f32'}, 'vec4<bool>(true)': set(),
                  'vec3<f32>(1)': set(), 'vec3<i32>(1)': set()}
        channels = {name: scalar for name, (_, scalar) in FORMATS.items()} | {'bgra8unorm': 'f32'}
        for name, channel in channels.items():
            for value, accepted in values.items():
                with self.subTest(format=name, value=value):
                    source = (texture('t', f'texture_storage_2d<{name},write>') + ENTRY +
                              f'{{textureStore(t,vec2u(0),{value});}}')
                    self.compile(source, None if channel in accepted else 'no implicit conversion')

    def test_bgra_storage_declares_no_format(self):
        store = 'textureStore(t,vec2i(0),vec4f(1));'
        load = 'let x=textureLoad(t,vec2i(0));'
        for access, body, expected in [('write', store, {56}), ('read', load, {55}), ('read_write', load + store, {55, 56})]:
            with self.subTest(access=access):
                code = self.compile(texture('t', f'texture_storage_2d<bgra8unorm,{access}>') + ENTRY + '{' + body + '}')
                self.assertEqual([args[-1] for op, args in code if op == 25], [0])
                capabilities = {args[0] for op, args in code if op == 17}
                self.assertEqual(capabilities & {49, 55, 56}, expected)

    def test_sampled_dimensions_types_and_sampling(self):
        for dimension, coordinate, layer in [('1d', '-1i', ''), ('2d', 'vec2i(-1,0)', ''),
                                             ('2d_array', 'vec2u(0)', ',1i'), ('3d', 'vec3u(0)', '')]:
            for scalar in ('f32', 'i32', 'u32'):
                self.compile(texture('t', f'texture_{dimension}<{scalar}>') + ENTRY +
                    '{let x=textureLoad(t,' + coordinate + layer + ',0i);let n=textureDimensions(t,0u);let l=textureNumLevels(t);}')
        for dimension, coordinate, layer in [('1d', '0.5', ''), ('2d', 'vec2f(0.5)', ''),
                ('2d_array', 'vec2f(0.5)', ',-1'), ('3d', 'vec3f(0.5)', ''),
                ('cube', 'vec3f(0.5)', ''), ('cube_array', 'vec3f(0.5)', ',3u')]:
            code = self.compile(texture('t', f'texture_{dimension}<f32>') + texture('s', 'sampler', 1) + ENTRY +
                '{let x=textureSampleLevel(t,s,' + coordinate + layer + ',0.0);let n=textureDimensions(t);}')
            self.assertTrue(any(op == 88 and args[-2] == 2 for op, args in code))
            self.assertFalse(any(op == 87 for op, _ in code))
            if layer:
                self.assertTrue(any(op == 112 for op, _ in code))
                self.assertTrue(any(op == 169 for op, _ in code))

    def test_gradients_bias_and_color_level_offsets(self):
        fragment = '@fragment fn main()->@location(0) vec4f'
        for shape, width, layer in [('2d', 2, ''), ('2d_array', 2, ',-1i'),
                                    ('3d', 3, ''), ('cube', 3, ''), ('cube_array', 3, ',3u')]:
            prefix = texture('t', f'texture_{shape}<f32>') + texture('s', 'sampler', 1)
            coords = f'vec{width}f(0.5)'
            offsets = ['', f',vec{width}i(-1)'] if shape not in ('cube', 'cube_array') else ['']
            for offset in offsets:
                for builtin, operands, opcode, mask in [
                    ('Grad', f',{coords},{coords}', 88, 4), ('Bias', ',32.0f', 87, 1),
                    ('Level', ',0.0f', 88, 2),
                ]:
                    with self.subTest(shape=shape, builtin=builtin, offset=offset):
                        code = self.compile(prefix + fragment + '{return textureSample' + builtin +
                            '(t,s,' + coords + layer + operands + offset + ');}')
                        sample = [args for op, args in code if op == opcode]
                        self.assertEqual(len(sample), 1)
                        self.assertEqual(sample[0][4], mask | (8 if offset else 0))
                        if builtin == 'Bias':
                            clamp = [args for op, args in code if op == 12 and args[3] == 43]
                            self.assertEqual(len(clamp), 1)
                            constants = {args[1]: args[2] for op, args in code if op == 43}
                            self.assertEqual(constants[clamp[0][-2]], 0xc1800000)
                            self.assertEqual(constants[clamp[0][-1]], 0x417fd70a)
        prefix = texture('t', 'texture_2d<f32>') + texture('s', 'sampler', 1)
        for body, error in [
            ('return textureSampleGrad(t,s,vec2f(0),vec3f(0),vec2f(0));', 'conversion'),
            ('return textureSampleGrad(t,s,vec2f(0),vec2f(0));', 'no matching'),
            ('return textureSampleBias(t,s,vec2f(0),vec2f(0));', 'conversion'),
            ('return textureSampleGrad(t,s,vec2f(0),vec2f(0),vec2f(0),vec2i(8));', 'outside'),
            ('var offset=vec2i(0);return textureSampleBias(t,s,vec2f(0),0.0,offset);', 'const expression'),
        ]:
            self.compile(prefix + fragment + '{' + body + '}', error)
        for shape, coords in [('1d<f32>', '0.0f'), ('depth_2d', 'vec2f(0)')]:
            prefix = texture('t', 'texture_' + shape) + texture('s', 'sampler', 1)
            self.compile(prefix + fragment + '{return textureSampleBias(t,s,' + coords + ',0.0f);}', 'no matching')

    def test_texture_gather_component_comparison_and_offsets(self):
        for shape, coords, layer in [('2d', 'vec2f(0.5)', ''), ('2d_array', 'vec2f(0.5)', ',-1i'),
                                     ('cube', 'vec3f(1,0,0)', ''), ('cube_array', 'vec3f(1,0,0)', ',3u')]:
            for scalar in ['f32', 'i32', 'u32', 'depth']:
                prefix = texture('t', f'texture_{shape}<{scalar}>' if scalar != 'depth' else 'texture_depth_' + shape)
                prefix += texture('s', 'sampler' if scalar != 'depth' else 'sampler_comparison', 1)
                offsets = ['', ',vec2i(-8,7)'] if shape in ('2d', '2d_array') else ['']
                for offset in offsets:
                    call = ('textureGather(2u,t,s,' + coords + layer + offset if scalar != 'depth' else
                            'textureGatherCompare(t,s,' + coords + layer + ',0.5' + offset) + ')'
                    code = self.compile(prefix + ENTRY + '{let value=' + call + ';}')
                    gathered = [a for op, a in code if op == (96 if scalar != 'depth' else 97)]
                    self.assertEqual(len(gathered), 1)
                    if scalar != 'depth':
                        constants = {a[1]: a[2] for op, a in code if op == 43}
                        self.assertEqual(constants[gathered[0][4]], 2)
                    if offset:
                        self.assertEqual(gathered[0][5], 8)
            prefix = texture('t', 'texture_depth_' + shape) + texture('s', 'sampler', 1)
            for offset in ['', ',vec2i(-8,7)'] if shape in ('2d', '2d_array') else ['']:
                arguments = 't,s,' + coords + layer + offset
                code = self.compile(prefix + ENTRY + '{let value:vec4f=textureGather(' + arguments + ');}')
                gathered = [a for op, a in code if op == 96]
                self.assertEqual(len(gathered), 1)
                self.assertEqual({a[1]: a[2] for op, a in code if op == 43}[gathered[0][4]], 0)
                self.assertEqual(gathered[0][5:6], (8,) if offset else ())
                # A depth texture has one component, so naming it is an error; any other texture needs it.
                self.compile(prefix + ENTRY + '{let value=textureGather(0,' + arguments + ');}', 'overload')
                self.compile(texture('t', f'texture_{shape}<f32>') + texture('s', 'sampler', 1) + ENTRY +
                             '{let value=textureGather(' + arguments + ');}', 'overload')
        prefix = texture('t', 'texture_2d<f32>') + texture('s', 'sampler', 1)
        for args in ['', '0u', '0u,t']:
            self.compile(prefix + ENTRY + '{let value=textureGather(' + args + ');}', 'context')
        self.compile(prefix + ENTRY + '{let value=textureGather(0u,t,s);}', 'overload')
        for component in ['4u', '-1i', 'lane']:
            self.compile(prefix + '@compute @workgroup_size(4) fn main(@builtin(local_invocation_index) lane:u32){'
                'let value=textureGather(' + component + ',t,s,vec2f(0.5));}', 'const integer')

    def test_depth_multisample_and_canonical_targets(self):
        for name, layer, multi in [('2d', '', False), ('2d_array', ',1', False), ('multisampled_2d', '', True)]:
            self.compile(texture('t', 'texture_depth_' + name) + ENTRY +
                '{let x:f32=textureLoad(t,vec2i(0)' + layer + ',0);let n=textureDimensions(t);' +
                ('let s=textureNumSamples(t);' if multi else 'let l=textureNumLevels(t);') + '}')
        for scalar in ('f32', 'i32', 'u32'):
            self.compile(texture('t', f'texture_multisampled_2d<{scalar}>') + ENTRY +
                '{let x=textureLoad(t,vec2i(-1),-1);let n=textureNumSamples(t);}')
        code = self.compile(texture('s', 'sampler') + texture('c', 'sampler_comparison', 1) + ENTRY + '{}')
        self.assertEqual(sum(op == 26 for op, _ in code), 1)
        code = self.compile(texture('a', 'texture_storage_2d<rgba8unorm,read>') +
            texture('b', 'texture_storage_2d<rgba8unorm,write>', 1) + ENTRY +
            '{let x=textureLoad(a,vec2i(0));textureStore(b,vec2i(0),x);}')
        self.assertEqual(sum(op == 25 for op, _ in code), 1)

    def test_guard_order_and_single_argument_evaluation(self):
        declarations = texture('t', 'texture_2d<f32>') + \
            '@group(0) @binding(1) var<storage,read_write> calls:array<i32>;'
        helper = 'fn level()->i32{calls[0]+=1;return calls[0];}'
        code = self.compile(declarations + helper + ENTRY + '{let x=textureLoad(t,vec2i(-1),level());}')
        self.assertEqual(sum(op == 57 for op, _ in code), 1)
        selects = {args[1]: index for index, (op, args) in enumerate(code) if op == 169}
        queries = [(index, args) for index, (op, args) in enumerate(code) if op == 103]
        self.assertEqual(len(queries), 1)
        index, args = queries[0]
        self.assertIn(args[-1], selects)
        self.assertLess(selects[args[-1]], index)
        fetch = next(index for index, (op, _) in enumerate(code) if op == 95)
        self.assertTrue(any(op == 250 for op, _ in code[index:fetch]))
        self.assertTrue(any(op == 175 for op, _ in code[:fetch]))
        self.assertTrue(any(op == 176 for op, _ in code[:fetch]))
        self.assertTrue(any(op == 245 for op, _ in code[fetch:]))

    def test_semantics_names_dead_code_and_uniformity(self):
        sampled = texture('t', 'texture_2d<f32>')
        read = texture('t', 'texture_storage_2d<rgba8unorm,read>')
        write = texture('t', 'texture_storage_2d<rgba8unorm,write>')
        cases = [
            (sampled, 'textureLoad(t,vec2i(0),0);', 'result context'),
            (sampled, 'let x=textureLoad(t,vec2f(0),0);', 'implicit conversion'),
            (sampled, 'let x=textureLoad(t,vec2i(0));', 'no matching'),
            (read, 'textureStore(t,vec2i(0),vec4f(0));', 'no matching'),
            (write, 'let x=textureLoad(t,vec2i(0));', 'no matching'),
            (sampled, 'let t=1;let x=textureLoad(t,vec2i(0),0);', 'texture handle'),
            (sampled, 'let textureLoad=1;let x=textureLoad(t,vec2i(0),0);', 'lexical value'),
            (sampled, 'return;let x=textureLoad(t,vec2f(0),0);', 'implicit conversion'),
            (sampled, 'let x=false&&(textureLoad(t,vec2f(0),0).x>0.0);', 'implicit conversion'),
            (sampled, 'var x:texture_2d<f32>;', 'constructible'),
        ]
        for declaration, body, error in cases:
            with self.subTest(body=body):
                self.compile(declaration + ENTRY + '{' + body + '}', error)
        self.compile('struct Bad { image:texture_2d<f32>, }' + ENTRY + '{}', 'member type')
        self.compile('@group(0) @binding(0) var<storage> t:texture_2d<f32>;' + ENTRY + '{}', 'handle address space')
        self.compile(texture('t', 'texture_storage_2d<rgb9e5ufloat,write>') + ENTRY + '{}', 'unsupported storage texture format')
        for access, error in [('read', None), ('read_write', 'uniform')]:
            self.compile(texture('t', f'texture_storage_2d<rgba8unorm,{access}>') + ENTRY +
                '{if(textureLoad(t,vec2i(0)).x>0.0){workgroupBarrier();}}', error)
        helper = 'fn load(x:texture_2d<f32>)->vec4f{return textureLoad(x,vec2i(0),0);}'
        self.compile(sampled + helper + ENTRY + '{let x=load(t);}')

    def test_explicit_depth_sampling_and_comparison(self):
        for shape, coords, layer in [('2d', 'vec2f(0.5)', ''),
                                     ('2d_array', 'vec2f(0.5)', ',-1i'),
                                     ('cube', 'vec3f(1,0,0)', ''),
                                     ('cube_array', 'vec3f(1,0,0)', ',0xffffffffu')]:
            source = texture('t', 'texture_depth_' + shape) + texture('s', 'sampler', 1) + \
                texture('c', 'sampler_comparison', 2) + ENTRY
            code = self.compile(source + '{let d:f32=textureSampleLevel(t,s,' + coords + layer + ',0u);' +
                'let p:f32=textureSampleCompareLevel(t,c,' + coords + layer + ',0.5);}')
            self.assertEqual(sum(op == 88 for op, _ in code), 1)
            self.assertEqual(sum(op == 90 for op, _ in code), 1)
            self.assertTrue(any(op == 112 for op, _ in code))
            if shape in ('2d', '2d_array'):
                code = self.compile(source + '{let d=textureSampleLevel(t,s,' + coords + layer + ',0i,vec2i(-8,7));' +
                    'let p=textureSampleCompareLevel(t,c,' + coords + layer + ',0.5,vec2i(7,-8));}')
                constants = {args[1] for op, args in code if op == 44}
                for op, args in code:
                    if op in (88, 90):
                        self.assertEqual(args[4 if op == 88 else 5], 10)
                        self.assertIn(args[-1], constants)
        source = texture('t', 'texture_depth_2d') + texture('c', 'sampler_comparison', 1) + ENTRY
        self.compile(source + '{let p=textureSampleCompareLevel(t,c,vec2f(0.5),0.5,vec2i(8));}', 'outside')
        self.compile(source + '{let o=vec2i(0);let p=textureSampleCompareLevel(t,c,vec2f(0.5),0.5,o);}', 'const expression')

    def test_retained_image_shader(self):
        root = Path(__file__).resolve().parents[4]
        source = (root / 'bench/kernels/texture_sample_to_storage_64.wgsl').read_text()
        code = self.compile(source)
        self.assertTrue(any(op == 95 for op, _ in code))
        self.assertTrue(any(op == 99 for op, _ in code))


if __name__ == '__main__':
    unittest.main()
