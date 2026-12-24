# SPDX-License-Identifier: MIT
"""Pointer address/content and call write-through uniformity controls."""
from pathlib import Path
import tempfile
from test_native_builtins import compile_shader

PREFIX = 'fn put(p:ptr<function,u32>,x:u32){*p=x;}\n'
UNIFORM_WRITE = PREFIX + '''@compute @workgroup_size(4)fn main(@builtin(local_invocation_index)i:u32){
var x=i;let p=&x;put(p,1u);if(x==1u){workgroupBarrier();}}'''
VARYING_WRITE = UNIFORM_WRITE.replace('var x=i;', 'var x=0u;').replace('put(p,1u)', 'put(p,i)')
READ = '''fn read_value(p:ptr<function,u32>)->u32{return *p;}
@compute @workgroup_size(4)fn main(@builtin(local_invocation_index)i:u32){var x=i;
if(read_value(&x)==0u){workgroupBarrier();}}'''
SEPARATE = '''fn put(p:ptr<function,u32>,q:ptr<function,u32>,x:u32){*p=x;*q=1u;}
@compute @workgroup_size(4)fn main(@builtin(local_invocation_index)i:u32){var x=0u;var y=i;
put(&x,&y,i);if(y==1u){workgroupBarrier();}}'''
BRANCH = PREFIX + '''@compute @workgroup_size(4)fn main(@builtin(local_invocation_index)i:u32){
var x=0u;let p=&x;if(i==0u){put(p,1u);}if(x==1u){workgroupBarrier();}}'''
LOAD = '''var<workgroup>a:array<u32,4>;
fn read_value(p:ptr<workgroup,u32>)->u32{return workgroupUniformLoad(p);}
@compute @workgroup_size(4)fn main(@builtin(local_invocation_index)i:u32){let p=&a[0];
if(read_value(p)==0u){workgroupBarrier();}}'''
SUBOBJECT = '''struct S { a:u32,b:u32 }
fn put(p:ptr<function,u32>){*p=1u;}
@compute @workgroup_size(4)fn main(@builtin(local_invocation_index)i:u32){var x:S;x.b=i;
put(&x.a);if(x.b==0u){workgroupBarrier();}}'''
RETURN_BRANCH = '''fn put(p:ptr<function,u32>,x:u32){if(x==0u){*p=1u;return;}*p=2u;}
@compute @workgroup_size(4)fn main(@builtin(local_invocation_index)i:u32){var x=0u;
put(&x,i);if(x==0u){workgroupBarrier();}}'''
ALIAS = PREFIX + '''@compute @workgroup_size(4)fn main(@builtin(local_invocation_index)i:u32){
var x=0u;let p=&x;let q=p;*q=i;if(*p==0u){workgroupBarrier();}}'''

# A target or a member read whose root is an expression, with and without '&'.
CONTENTS = '''@group(0)@binding(0)var<storage,read_write>s:u32;
@compute @workgroup_size(4)fn main(){var v=vec4u();var a=array<u32,4>();
%s if(%s==1u){workgroupBarrier();}}'''
VARYING_TARGETS = (('(a[s])=1u;', 'a[0]'), ('(a)[s]=1u;', 'a[0]'), ('(a[0])=s;', 'a[1]'), ('(v).x=s;', 'v.y'),
                   ('let p=&a;(*p)[1]=s;', 'a[0]'), ('let p=&v;(*p).x=s;', 'v.y'), ('(v)=vec4u(s);', 'v.x'),
                   ('(a[0])+=s;', 'a[0]'), ('v=vec4u(s);', '(&v).y'), ('v=vec4u(s);', '(&v).yw.x'),
                   ('a[1]=s;', '(&a)[0]'))
UNIFORM_TARGETS = (('(a[1])=1u;', 'a[0]'), ('v=vec4u(s);(v)=vec4u(1u);', 'v.x'), ('let p=&a;(*p)[1]=2u;', 'a[0]'),
                   ('(v).x=s;', 'a[0]'), ('v=vec4u(1u);', '(&v).yw.x'), ('a[1]=2u;', '(&a)[0]'))
# A swizzle of every component replaces the variable's value; any other swizzle leaves some of it.
# This holds for a pointer to the variable too, but not for a vector inside a larger one.
SWIZZLE_UNIFORM = (('v=vec4u(s);v.wxzy=vec4u(1u);', 'v.x'), ('v=vec4u(s);v.wzyx.yxwz=vec4u(1u);', 'v.x'),
                   ('v=vec4u(s);(v).wzyx.abgr=vec4u(1u);', 'v.x'), ('v=vec4u(s);let p=&v;p.wzyx=vec4u(1u);', 'v.x'),
                   ('var w=vec2u(s);w.yx=vec2u(1u);', 'w.x'))
SWIZZLE_VARYING = (('v=vec4u(s);v.xyz=vec3u(1u);', 'v.x'), ('v.xyzw=vec4u(s);', 'v.x'), ('v=vec4u(s);v.xyzw+=vec4u(1u);', 'v.x'),
                   ('v=vec4u(s);if(s==0u){v.xyzw=vec4u(1u);}', 'v.x'), ('v=vec4u(s);v.wzyx=v;', 'v.x'),
                   ('var m=array(vec4u(s),vec4u(s));m[0].wzyx=vec4u(1u);', 'm[1].x'),
                   ('var m=array(vec4u(s),vec4u(s));let p=&m[0];p.wzyx=vec4u(1u);', 'm[1].x'))

# A dispatch has one subgroup size; a draw may use several.
SIZE_COMPUTE = '''enable subgroups;@compute @workgroup_size(4)fn main(@builtin(subgroup_size)n:u32){
if(n==8u){workgroupBarrier();}}'''
SIZE_FRAGMENT = '''enable subgroups;@fragment fn main(@builtin(subgroup_size)n:u32,@location(0)x:f32)->@location(0)vec4f{
var y=0.0;if(n==8u){y=dpdx(x);}return vec4f(y);}'''


def main():
    with tempfile.TemporaryDirectory(prefix='doe-pointer-uniformity-') as temporary:
        directory = Path(temporary)
        for name, source in (('overwrite', UNIFORM_WRITE), ('separate', SEPARATE), ('uniform_load', LOAD),
                             ('uniform_read', READ.replace('var x=i;', 'var x=1u;')),
                             ('nested_write', UNIFORM_WRITE.replace('put(p,1u)', 'relay(p,1u)') +
                              '\nfn relay(p:ptr<function,u32>,x:u32){put(p,x);}')):
            for target in ('spirv', 'msl', 'hlsl'):
                compile_shader(directory, name, source, target)
        for index, source in enumerate((VARYING_WRITE, READ, BRANCH, SUBOBJECT, RETURN_BRANCH, ALIAS,
                                        VARYING_WRITE.replace('put(p,i)', 'relay(p,i)') + '\nfn relay(p:ptr<function,u32>,x:u32){put(p,x);}',
                                        SEPARATE.replace('if(y==1u)', 'if(x==1u)'),
                                        LOAD.replace('let p=&a[0]', 'let p=&a[i]'))):
            compile_shader(directory, f'invalid{index}', source, 'spirv', False)
        compile_shader(directory, 'size_compute', SIZE_COMPUTE, 'spirv')
        compile_shader(directory, 'size_fragment', SIZE_FRAGMENT, 'spirv', False)
        for valid, cases in ((True, UNIFORM_TARGETS + SWIZZLE_UNIFORM), (False, VARYING_TARGETS + SWIZZLE_VARYING)):
            for index, case in enumerate(cases):
                compile_shader(directory, f'target_{valid}{index}', CONTENTS % case, 'spirv', valid)
    print('pointer pointee sensitivity, output dependencies, aliases and collective address controls passed')

if __name__ == '__main__':
    main()
