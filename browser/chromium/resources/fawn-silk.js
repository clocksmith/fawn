// Flows is liquid silk: the fluid stretches a sheet of folds, which slowly relaxes and heals.
// Each cell remembers how far its material has travelled. Folds, pigment and light are all
// functions of where the material came from, so ribbons stay sharp however far they stretch.
const SILK_POLICY = Object.freeze({
  version: 1,
  uniformFloats: 12,
  motionGrid: 64,
  healS: 5,
  wakeS: 1.8,
  tension: 0.3,
  pigmentRate: 1.3,
  ambientForce: 0.085,
  motionGain: 1.1,
  motionResponse: 22,
  motionLimit: 2.6,
  slope: 0.034,
  subjectPresence: 0.34,
});

// Material coordinate to fold height and colour. Shared by the pigment field and the lighting.
const SILK_MATERIAL_WGSL = `
fn silkHeight(r:vec2<f32>,time:f32)->f32 {
 let bend=r+vec2<f32>(sin(r.y*7.0+1.3+sin(r.x*5.0)),cos(r.x*6.0+sin(r.y*4.0+time*0.05)))*0.085;
 let along=bend.x*0.62+bend.y*0.78;
 let broad=sin(along*17.0+1.4*sin(bend.y*8.0-time*0.06));
 let fold=sin(along*39.0+2.1*sin(bend.x*9.0+0.7));
 return broad*0.70+fold*0.20+sin(along*96.0+bend.x*23.0)*0.035;
}
fn silkPigment(r:vec2<f32>,height:f32,shift:f32,time:f32)->vec3<f32> {
 let phase=r.x*0.85+r.y*0.55+height*0.13+shift+time*0.012;
 let hue=0.5+0.5*cos(6.28318*(phase+vec3<f32>(0.0,0.36,0.64)));
 // Rose, amber, mint and violet, never olive: green only appears beside blue.
 let vivid=mix(hue,vec3<f32>(max(hue.r,hue.b*0.35),hue.g*(0.55+0.45*hue.b),max(hue.b,0.30)),0.75);
 return vivid*vec3<f32>(1.05,0.95,1.10)+vec3<f32>(0.05,0.03,0.09);
}
`;
const PARAMS = `
struct Silk { grid:vec4<f32>, extent:vec4<f32>, ambient:vec4<f32> }
@group(0) @binding(0) var<uniform> s:Silk;
fn cell(p:vec2<i32>)->u32 {
 let q=clamp(p,vec2<i32>(0),vec2<i32>(i32(s.grid.x)-1));return u32(q.y)*u32(s.grid.x)+u32(q.x);
}
`;
// Add slow currents and the person's own movement to the live velocity field.
const STIR_WGSL = PARAMS + `
@group(0) @binding(1) var<storage,read_write> velocity:array<vec4<f32>>;
@group(0) @binding(2) var<storage,read> motion:array<vec4<f32>>;
fn motionCell(p:vec2<i32>)->vec4<f32> {
 let q=clamp(p,vec2<i32>(0),vec2<i32>(${SILK_POLICY.motionGrid - 1}));return motion[u32(q.y*${SILK_POLICY.motionGrid}+q.x)];
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g:vec3<u32>) {
 let n=u32(s.grid.x);if(g.x>=n||g.y>=n){return;}
 let i=g.y*n+g.x;let uv=(vec2<f32>(g.xy)+0.5)/s.grid.x;let t=s.grid.z;
 var v=velocity[i].xy;
 // Curl of a drifting stream function: currents wander without piling fluid up.
 let a=uv*vec2<f32>(6.2,5.4)+vec2<f32>(t*0.11,-t*0.07);let b=uv*vec2<f32>(11.0,12.5)+vec2<f32>(-t*0.09,t*0.13);
 v+=(vec2<f32>(-sin(a.x)*sin(a.y),-cos(a.x)*cos(a.y))
   +vec2<f32>(-cos(b.x)*sin(b.y),sin(b.x)*cos(b.y))*0.55)*s.ambient.x*s.grid.y;
 let screen=(uv-0.5)/s.extent.xy+0.5;
 if(s.extent.z>0.0&&all(screen>vec2<f32>(0))&&all(screen<vec2<f32>(1))){
  let p=screen*${SILK_POLICY.motionGrid}.0-0.5;let c=vec2<i32>(floor(p));let f=fract(p);
  let m=mix(mix(motionCell(c),motionCell(c+vec2<i32>(1,0)),f.x),
    mix(motionCell(c+vec2<i32>(0,1)),motionCell(c+vec2<i32>(1,1)),f.x),f.y);
  // Motion arrives in screens per second; the field moves in world widths per second.
  var push=m.xy*s.extent.xy*${SILK_POLICY.motionGain};
  push/=max(1.0,length(push)/${SILK_POLICY.motionLimit});
  v+=(push-v)*m.z*s.extent.z*(1.0-exp(-s.grid.y*${SILK_POLICY.motionResponse}.0));
 }
 velocity[i]=vec4<f32>(v,0,0);
}
`;
// xy: how far this material has travelled. z: energy left by whatever last moved it.
const CARRY_WGSL = PARAMS + `
@group(0) @binding(1) var<storage,read> source:array<vec4<f32>>;
@group(0) @binding(2) var<storage,read_write> result:array<vec4<f32>>;
@group(0) @binding(3) var<storage,read> velocity:array<vec4<f32>>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g:vec3<u32>) {
 let n=u32(s.grid.x);if(g.x>=n||g.y>=n){return;}
 let i=g.y*n+g.x;let dt=s.grid.y*0.82;
 // The solver leaves alternating-cell noise that fluid hides but a mirror-like sheet shows.
 var v=vec2<f32>(0);
 for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){
  v+=velocity[cell(vec2<i32>(g.xy)+vec2<i32>(x,y))].xy*f32((2-abs(x))*(2-abs(y)))/16.0;
 }}
 let p=vec2<f32>(g.xy)-v*dt*s.grid.x;let c=vec2<i32>(floor(p));let f=fract(p);
 let old=mix(mix(source[cell(c)],source[cell(c+vec2<i32>(1,0))],f.x),
   mix(source[cell(c+vec2<i32>(0,1))],source[cell(c+vec2<i32>(1,1))],f.x),f.y);
 // Surface tension irons out ripples near the grid's own size.
 let around=0.25*(source[cell(c+vec2<i32>(-1,0))]+source[cell(c+vec2<i32>(2,0))]
   +source[cell(c+vec2<i32>(0,-1))]+source[cell(c+vec2<i32>(0,2))]);
 let smoothed=mix(old.xy,around.xy,${SILK_POLICY.tension});
 // The unseen walls hold the sheet still; relax there so no seam builds up along them.
 let uv=(vec2<f32>(g.xy)+0.5)/s.grid.x;let inset=min(min(uv.x,uv.y),min(1.0-uv.x,1.0-uv.y));
 let heal=1.0/${SILK_POLICY.healS}.0+5.0*(1.0-smoothstep(0.0,0.09,inset));
 let travelled=(smoothed+v*dt)*exp(-s.grid.y*heal);
 let wake=max(old.z*exp(-s.grid.y/${SILK_POLICY.wakeS}),smoothstep(0.25,1.3,length(v)));
 result[i]=vec4<f32>(travelled,wake,0);
}
`;
// The pigment every parcel carries into the next state is the silk's own colour.
const PIGMENT_WGSL = PARAMS + SILK_MATERIAL_WGSL + `
@group(0) @binding(1) var<storage,read> silk:array<vec4<f32>>;
@group(0) @binding(2) var<storage,read_write> dye:array<vec4<f32>>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g:vec3<u32>) {
 let n=u32(s.grid.x);if(g.x>=n||g.y>=n){return;}
 let i=g.y*n+g.x;let r=(vec2<f32>(g.xy)+0.5)/s.grid.x-silk[i].xy;let height=silkHeight(r,s.grid.z);
 let color=silkPigment(r,height,silk[i].z*0.2,s.grid.z)*(0.62+0.38*height);
 dye[i]=vec4<f32>(mix(dye[i].rgb,color,1.0-exp(-s.grid.y*${SILK_POLICY.pigmentRate})),1);
}
`;
// Smooth quadratic interpolation gives the sheet continuous normals, with its derivatives
// in the same nine reads. Requires silkField, u.material.w (grid) and flowDye in scope.
const SILK_SURFACE_WGSL = SILK_MATERIAL_WGSL + `
fn silkSurface(uv:vec2<f32>,pixel:f32,time:f32)->vec3<f32> {
 let n=u.material.w;let p=uv*n-0.5;let c=floor(p+0.5);let f=p-c;
 let wx=vec3<f32>(0.5*(0.5-f.x)*(0.5-f.x),0.75-f.x*f.x,0.5*(0.5+f.x)*(0.5+f.x));
 let wy=vec3<f32>(0.5*(0.5-f.y)*(0.5-f.y),0.75-f.y*f.y,0.5*(0.5+f.y)*(0.5+f.y));
 let dx=vec3<f32>(f.x-0.5,-2.0*f.x,f.x+0.5)*n;let dy=vec3<f32>(f.y-0.5,-2.0*f.y,f.y+0.5)*n;
 var d=vec3<f32>(0);var ddx=vec2<f32>(0);var ddy=vec2<f32>(0);var carried=vec3<f32>(0);
 for(var y=0;y<3;y++){for(var x=0;x<3;x++){
  let q=clamp(vec2<i32>(c)+vec2<i32>(x-1,y-1),vec2<i32>(0),vec2<i32>(i32(n)-1));let i=u32(q.y*i32(n)+q.x);
  let v=silkField[i].xyz;let w=wx[x]*wy[y];
  d+=v*w;ddx+=v.xy*dx[x]*wy[y];ddy+=v.xy*wx[x]*dy[y];carried+=flowDye[i].rgb*w;
 }}
 let r=uv-d.xy;let e=0.0015;let h=silkHeight(r,time);
 let slope=vec2<f32>(silkHeight(r+vec2<f32>(e,0),time)-h,silkHeight(r+vec2<f32>(0,e),time)-h)/e;
 var g=vec2<f32>(dot(slope,vec2<f32>(1,0)-ddx),dot(slope,vec2<f32>(0,1)-ddy));
 // Folds finer than a pixel become sheen instead of noise.
 let fine=1.0-smoothstep(0.35,1.6,length(g)*pixel);
 g*=${SILK_POLICY.slope}*fine;g/=1.0+0.35*length(g);
 let normal=normalize(vec3<f32>(-g,1));
 let light=normalize(vec3<f32>(-0.42,0.62,0.66));
 let half=normalize(light+vec3<f32>(0,0,1));
 let thread=normalize(vec3<f32>(-g.y,g.x+0.0001,0));
 let facing=max(dot(normal,light),0.0);
 let grazing=pow(1.0-normal.z,1.5);
 let lift=0.5+0.5*h*fine;
 let pigment=mix(max(carried,vec3<f32>(0)),silkPigment(r,h*fine,d.z*0.2+grazing*0.35,time),0.62);
 // Troughs stay deep and translucent; crests catch the light.
 let body=pigment*(0.16+1.05*facing*facing)*mix(0.34,1.20,lift);
 let across=dot(thread,half);
 let sheen=pow(max(1.0-across*across,0.0),18.0)*pow(max(dot(normal,half),0.0),26.0);
 let rim=silkPigment(r+vec2<f32>(0.31,0.17),h,0.25,time)*grazing*0.34;
 return body+rim+(pigment*0.5+vec3<f32>(0.52,0.48,0.50))*sheen*(0.55+0.45*lift)
   +pigment*d.z*(0.18+0.5*sheen);
}
`;
export { SILK_POLICY, SILK_SURFACE_WGSL, STIR_WGSL, CARRY_WGSL, PIGMENT_WGSL };
