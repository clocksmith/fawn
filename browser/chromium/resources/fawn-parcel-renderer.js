// Surface and point appearances reconstruct the same independently moving parcels.
import { PARCEL_STRUCT } from './fawn-parcels.js';
import { SCENE_PULSE_WGSL, packSceneWeights } from './fawn-scenes.js';
import { SILK_POLICY, SILK_SURFACE_WGSL } from './fawn-silk.js';
import { WORKGROUP_SIZE } from './fawn-wave-shaders.js';
const PARCEL_RENDER_POLICY = Object.freeze({
  version: 15,
  accumulationCapacity: 4096,
  materialBound: 8,
  fluidRadiusCells: 2.2,
  formedRadiusCells: 1.5,
  particleRadiusPx: 1.6,
  particleStretch: 0.75,
  maximumParticleStretch: 1.6,
  radianceFloor: 0.001,
  coverageGain: 2.5,
  exposure: 1.65,
  flowGlintPixels: 2,
  flowGlintStrength: 0.2,
  flowGlintSharpness: 12,
  flowSaturation: 0.82,
  flowBodyLight: 1.08,
  backgroundGlintStrength: 0.032,
  filmPigmentMix: 0.8,
  filmAmbientLight: 0.48,
  filmBackground: Object.freeze([0.045, 0.062, 0.085]),
  particleTrailS: 0.4,
  filmDensity: Object.freeze([0.7, 1.4]),
  filmDensityTapPx: 4,
  filmHeight: Object.freeze([0.13, 0.25]),
  fieldPresence: 0.3,
  portraitLikeness: 0.8,
  portraitPrism: Object.freeze([0.22, 0.45]),
  portraitLight: 1.25,
  portraitSettleS: 0.4,
  // Broad footprints need few texels: draw parcels so the smallest radius is this many.
  splatRadiusTexels: 4,
  splatLevels: 8,
  minimumSplatScale: 0.25,
});
const HEADER = `
struct Params { view:vec4<f32>, screen:vec4<f32>, theme:vec4<f32>, material:vec4<f32>, trail:vec4<f32>, splat:vec4<f32> }
@group(0) @binding(0) var<uniform> u:Params;
${SCENE_PULSE_WGSL}`;
function parcelSplats(colorOnly = false) {
  return HEADER +
  `
${PARCEL_STRUCT}
@group(0) @binding(1) var<storage,read> parcels:array<Parcel>;
struct Out { @builtin(position) position:vec4<f32>, @location(0) local:vec2<f32>,
 @location(1) color:vec3<f32>, @location(2) material:vec4<f32> }
@vertex fn vs(@builtin(vertex_index) vertex:u32,@builtin(instance_index) instance:u32)->Out {
 let quad=array<vec2<f32>,4>(vec2<f32>(-1,-1),vec2<f32>(1,-1),vec2<f32>(-1,1),vec2<f32>(1,1));
 let p=parcels[instance];let local=quad[vertex];var out:Out;
 enterScene(p.pos,u.theme,u.screen.w,u.trail.w);
 // Free footprints differ by scene; gathered ones do not.
 let free=mix(u.material.z,u.material.y,scene.z);
 let radius=mix(free,min(free,u.trail.z),scene.w)*(1.0+pulseRim*0.35)
   // Melting particles swell and run together before the liquid closes over them.
   *(1.0+1.1*pulseInto.x*smoothstep(0.0,0.12,pulseAge)*(1.0-smoothstep(0.3,0.8,pulseAge)));
 let direction=select(vec2<f32>(1,0),p.vel/max(length(p.vel),0.000001),length(p.vel)>0.000001);
 let stretch=1.0+scene.z*min(length(p.vel)*${PARCEL_RENDER_POLICY.particleStretch},${PARCEL_RENDER_POLICY.maximumParticleStretch}-1.0);
 let offset=(direction*local.x*stretch+vec2<f32>(-direction.y,direction.x)*local.y)*radius;
 out.position=vec4<f32>((p.pos+offset)/u.view.xy,0,1);
 out.local=local;out.color=clamp(p.color.rgb,vec3<f32>(0),vec3<f32>(${PARCEL_RENDER_POLICY.materialBound}));
 out.material=clamp(p.material,vec4<f32>(-${PARCEL_RENDER_POLICY.materialBound}),vec4<f32>(${PARCEL_RENDER_POLICY.materialBound}));return out;
}
${colorOnly ? '' : 'struct Moments { @location(0) color:vec4<f32>, @location(1) geometry:vec4<f32> }'}
@fragment fn fs(in:Out)->${colorOnly ? '@location(0) vec4<f32>' : 'Moments'} {
 let r2=dot(in.local,in.local);
 if(r2>=1.0){discard;}
 // The quad's radius and elongation morph; there is only one material footprint.
 let footprint=max(0.0,1.0-r2);let kernel=footprint*footprint*u.view.w;
 ${colorOnly ? 'return vec4<f32>(in.color*kernel,kernel);'
 : 'var out:Moments;out.color=vec4<f32>(in.color*kernel,kernel);out.geometry=in.material*kernel;return out;'}
}
`;
}
const PARCEL_SPLATS = parcelSplats();
const MAGNETIC_SPLATS = parcelSplats(true);
const MAGNETIC_LIGHTING = HEADER + `
@group(0) @binding(1) var<storage,read> wave:array<vec4<f32>>;
@group(0) @binding(2) var<storage,read_write> lighting:array<vec4<f32>>;
fn heightAt(p:vec2<i32>,size:i32)->f32 {
 let q=clamp(p,vec2<i32>(0),vec2<i32>(size-1));
 return wave[u32(q.y*size+q.x)].x;
}
@compute @workgroup_size(${WORKGROUP_SIZE},${WORKGROUP_SIZE})
fn main(@builtin(global_invocation_id) gid:vec3<u32>){
 let size=i32(u.material.w);let p=vec2<i32>(gid.xy);
 if(p.x>=size||p.y>=size){return;}
 let i=u32(p.y*size+p.x);let center=wave[i];
 let dx=heightAt(p+vec2<i32>(1,0),size)-heightAt(p-vec2<i32>(1,0),size);
 let dy=heightAt(p+vec2<i32>(0,1),size)-heightAt(p-vec2<i32>(0,1),size);
 lighting[i]=vec4<f32>(center.x,dx,dy,center.w);
}
`;
const PARCEL_SURFACE =
  HEADER +
  `
@group(0) @binding(1) var imageSampler:sampler;
@group(0) @binding(2) var colorField:texture_2d<f32>;
@group(0) @binding(3) var geometryField:texture_2d<f32>;
@group(0) @binding(4) var<storage,read> magneticField:array<vec4<f32>>;
@group(0) @binding(5) var<storage,read> flowDye:array<vec4<f32>>;
@group(0) @binding(6) var<storage,read> silkField:array<vec4<f32>>;
@group(0) @binding(7) var trailField:texture_2d<f32>;
// Settled scenes compile without the blends: 0 any, 1 free silk, 2 Flows with a subject, 3 Magnets.
override kind:i32=0;
${SILK_SURFACE_WGSL}fn filmAt(cell:vec2<f32>)->vec4<f32> {
 let size=u.material.w;let p=clamp(cell,vec2<f32>(0),vec2<f32>(size-1));
 let b=vec2<u32>(floor(p));let f=fract(p);let q=min(b+vec2<u32>(1),vec2<u32>(u32(size)-1u));
 return mix(mix(magneticField[b.y*u32(size)+b.x],magneticField[b.y*u32(size)+q.x],f.x),
   mix(magneticField[q.y*u32(size)+b.x],magneticField[q.y*u32(size)+q.x],f.x),f.y);
}
struct Out { @builtin(position) position:vec4<f32>,@location(0) uv:vec2<f32> }
@vertex fn vs(@builtin(vertex_index) i:u32)->Out {
 let quad=array<vec2<f32>,4>(vec2<f32>(-1,-1),vec2<f32>(1,-1),vec2<f32>(-1,1),vec2<f32>(1,1));
 var out:Out;out.position=vec4<f32>(quad[i],0,1);out.uv=quad[i]*vec2<f32>(0.5,-0.5)+0.5;return out;
}
// Parcels fill the top-left part of their textures; stay half a texel inside it.
fn splatUV(uv:vec2<f32>)->vec2<f32> {return clamp(uv*u.splat.xy,u.screen.xy*0.5,u.splat.xy-u.screen.xy*0.5);}
fn materialAt(uv:vec2<f32>)->vec4<f32> {
 let at=splatUV(uv);let weight=textureSampleLevel(colorField,imageSampler,at,0.0).a;
 return textureSampleLevel(geometryField,imageSampler,at,0.0)/max(weight,0.000001);
}
fn spectral(t:f32)->vec3<f32> {return 0.5+0.5*cos(vec3<f32>(0,2,4)+t*6.28318);}
fn densityAt(uv:vec2<f32>)->f32 {return textureSampleLevel(colorField,imageSampler,splatUV(uv),0.0).a/max(u.view.w,0.000001);}
fn shade(in:Out)->vec4<f32> {
 if(kind==0){enterScene((in.uv*vec2<f32>(2,-2)+vec2<f32>(-1,1))*u.view.xy,u.theme,u.screen.w,u.trail.w);}
 else if(kind==3){scene=vec4<f32>(0,1,0,u.theme.w);}
 else{scene=vec4<f32>(1,0,0,u.theme.w);}
 if(kind==1){
  let free=(in.uv*vec2<f32>(2,-2)+vec2<f32>(-1,1))*u.view.xy*0.5+0.5;
  return vec4<f32>(1.0-exp(-silkSurface(free,max(u.view.x,u.view.y)*u.screen.x,u.screen.w)*${PARCEL_RENDER_POLICY.exposure}),1);
 }
 let color=textureSampleLevel(colorField,imageSampler,splatUV(in.uv),0.0);let density=color.a/max(u.view.w,0.000001);
 let pigment=color.rgb/max(color.a,0.000001);let material=materialAt(in.uv);
 let pointColor=clamp(pigment*(0.85+material.w*0.15),vec3<f32>(0),vec3<f32>(1.0-${PARCEL_RENDER_POLICY.radianceFloor}));
 let carried=1.0-exp(-density*${PARCEL_RENDER_POLICY.coverageGain});
 // At the particle endpoint no surface solver or lighting sample contributes.
 if(scene.z==1.0){
  let background=vec3<f32>(0.010,0.016,0.013);
  return vec4<f32>(mix(background,max(pointColor,background),carried),1);
 }
 var gradient=vec2<f32>(0);
 if(scene.x>0.0){
  let texel=u.screen.xy/u.splat.xy;
  let l=materialAt(in.uv-vec2<f32>(texel.x,0)).x;
  let r=materialAt(in.uv+vec2<f32>(texel.x,0)).x;
  let b=materialAt(in.uv+vec2<f32>(0,texel.y)).x;
  let t=materialAt(in.uv-vec2<f32>(0,texel.y)).x;
  gradient=vec2<f32>(r-l,t-b)*(u.screen.z*0.25)*u.splat.xy;
 }
 let fieldUV=(in.uv*vec2<f32>(2,-2)+vec2<f32>(-1,1))*u.view.xy*0.5+0.5;
 let fluidWeight=scene.x+scene.y;
 let magnetic=scene.y/max(fluidWeight,0.000001);
 let pointness=scene.z;
 var c=vec4<f32>(0);var filmGradient=vec2<f32>(0);
 if(scene.y>0.0){
  let cell=fieldUV*u.material.w-0.5;
  c=filmAt(cell);filmGradient=c.yz;
  // At the outer half-cells the original taps clamp independently.
  if(any(cell<vec2<f32>(0))||any(cell>vec2<f32>(u.material.w-1.0))){
   filmGradient=vec2<f32>(filmAt(cell+vec2<f32>(1,0)).x-filmAt(cell-vec2<f32>(1,0)).x,
     filmAt(cell+vec2<f32>(0,1)).x-filmAt(cell-vec2<f32>(0,1)).x);
  }
  filmGradient*=u.material.w*0.5;
 }
 let slope=mix(gradient*0.12,filmGradient*0.12,magnetic);
 let normal=normalize(vec3<f32>(-slope*(1.0-pointness),1));
 let fresnel=pow(1.0-max(normal.z,0.0),3.0);
 let ridge=smoothstep(0.20,4.0,length(filmGradient));
 let height=material.x;
 let curl=abs(material.z);
 let speed=material.w;
 let reflection=log(1.0+max(c.w,0.0));
 let flowPhase=height*0.22+curl*0.36+u.screen.w*0.020;
 let filmPhase=c.x*0.34+reflection*0.14+fresnel*0.55+dot(normal.xy,vec2<f32>(0.4,-0.3))+u.screen.w*0.015;
 let prism=spectral(mix(flowPhase,filmPhase,magnetic));
 let contour=pow(0.5+0.5*sin(reflection*8.0-c.x*2.0),12.0);
 let light=normalize(vec3<f32>(0.45,0.60,1));let halfVector=normalize(light+vec3<f32>(0,0,1));
 // Soft highlights follow the carried relief; ambient light can move while the fluid rests.
 let facet=floor(in.position.xy/${PARCEL_RENDER_POLICY.flowGlintPixels});
 let grain=fract(sin(dot(facet,vec2<f32>(12.9898,78.233)))*43758.5453);
 // Pixel glitter rides the visible relief, live or carried.
 let shimmer=pow(0.5+0.5*sin(grain*6.28318+height*8.0+curl*3.0+u.material.x*0.65),${PARCEL_RENDER_POLICY.flowGlintSharpness}.0);
 let glint=pow(max(dot(reflect(normalize(vec3<f32>(0.20,-0.16,-1.0)),normal),vec3<f32>(0,0,1)),0.0),20.0);
 let secondary=spectral(speed*0.30+normal.x*0.15-normal.y*0.08);
 let metallic=mix(vec3<f32>(0.05,0.06,0.08),prism,0.52)
   +secondary*fresnel*0.22+vec3<f32>(1.0,0.96,0.93)*glint*0.34;
 let albedo=mix(pigment,prism,${PARCEL_RENDER_POLICY.filmPigmentMix}*magnetic);
 let bodyGain=mix(${PARCEL_RENDER_POLICY.flowBodyLight}+speed*0.24,${PARCEL_RENDER_POLICY.filmAmbientLight},magnetic);
 let filmSpec=pow(max(dot(normal,halfVector),0.0),64.0)*ridge;
 // Gathered film still reflects ambient light where the advected dye is dark.
 let reflectedBody=(vec3<f32>(0.12,0.16,0.19)+0.10*secondary)*scene.w;
 let fluidLight=albedo*(bodyGain+0.42*scene.w)+reflectedBody
   +(prism*curl*0.030+metallic*(0.22+height*0.14))*(1.0-magnetic)
   +magnetic*(prism*ridge*(0.02+contour*0.40+fresnel*0.16)+vec3<f32>(0.8,0.88,1)*filmSpec*0.28)
   +vec3<f32>(1.0,0.96,0.93)*shimmer*(0.25+glint*0.75)*${PARCEL_RENDER_POLICY.flowGlintStrength}*(1.0-magnetic);
 let pointRadiance=-log(max(1.0-pointColor,vec3<f32>(${PARCEL_RENDER_POLICY.radianceFloor})))/${PARCEL_RENDER_POLICY.exposure};
 let radiance=mix(fluidLight,pointRadiance,pointness);
 let tone=1.0-exp(-max(radiance,vec3<f32>(0))*${PARCEL_RENDER_POLICY.exposure});
 let saturation=1.0-(1.0-${PARCEL_RENDER_POLICY.flowSaturation})*scene.x;
 let appearance=mix(vec3<f32>(dot(tone,vec3<f32>(0.2126,0.7152,0.0722))),tone,saturation);
 // A live person keeps their own light and shade under each scene's iridescence.
 let likeness=pointColor*${PARCEL_RENDER_POLICY.portraitLight}
   *mix(vec3<f32>(1),0.45+1.1*prism,mix(${PARCEL_RENDER_POLICY.portraitPrism.join(',')},magnetic))
   +vec3<f32>(0.8,0.88,1)*(filmSpec*0.35*magnetic+glint*0.12*(1.0-magnetic));
 let lit=mix(appearance,min(likeness,vec3<f32>(1)),u.trail.y*(1.0-pointness)*${PARCEL_RENDER_POLICY.portraitLikeness});
 // Visibility belongs to moving material; no full-sheet image fills or fades underneath it.
 // Unformed magnetic film is continuous material the field holds: stray parcels and weak-field
 // areas stay clear instead of showing single fluid parcels.
 let tap=u.screen.xy*${PARCEL_RENDER_POLICY.filmDensityTapPx}.0;
 let filmDensity=(density+densityAt(in.uv+tap)+densityAt(in.uv-tap)
   +densityAt(in.uv+vec2<f32>(tap.x,-tap.y))+densityAt(in.uv+vec2<f32>(-tap.x,tap.y)))*0.2;
 // The forming mark keeps the continuous film but leaves the field mask so it shows whole.
 var lifted=lit+(prism*0.42+vec3<f32>(0.08,0.10,0.13))*pulseRim;
 let film=smoothstep(${PARCEL_RENDER_POLICY.filmDensity.join(',')},filmDensity)
   *mix(smoothstep(${PARCEL_RENDER_POLICY.filmHeight.join(',')},c.x),1.0,scene.w);
 // Loose Flows material is the silk itself; parcels take over as they gather.
 let melting=pulseInto.x*smoothstep(-0.02,0.02,pulseAge)*(1.0-smoothstep(0.15,0.65,pulseAge));
 let gathered=mix(1.0,max(smoothstep(0.02,0.5,scene.w),melting),scene.x);
 let coverage=mix(carried*gathered,film,magnetic*(1.0-pointness)*(1.0-scene.w));
 var background=vec3<f32>(0.040,0.055,0.070)*scene.x+vec3<f32>(${PARCEL_RENDER_POLICY.filmBackground.join(',')})*scene.y
   +vec3<f32>(0.010,0.016,0.013)*scene.z
   +vec3<f32>(1.0,0.96,0.93)*shimmer*${PARCEL_RENDER_POLICY.backgroundGlintStrength}*scene.x;
 if(scene.x>0.0){
  // The subject stands in the liquid rather than using it all up.
  let presence=max(1.0-smoothstep(0.02,0.7,scene.w),${SILK_POLICY.subjectPresence});
  let sheet=1.0-exp(-silkSurface(fieldUV,2.0*max(u.view.x,u.view.y)*0.5*u.screen.x*1.0,u.screen.w)*${PARCEL_RENDER_POLICY.exposure});
  background=mix(background,sheet+pulseRim*prism*0.4,presence*scene.x);
 }
 // Behind a gathered subject the magnets' own field stays faintly visible.
 background=mix(background,tone,scene.y*scene.w*${PARCEL_RENDER_POLICY.fieldPresence}
   *smoothstep(${PARCEL_RENDER_POLICY.filmHeight.join(',')},c.x));
 let crystal=select(0.0,1.0,pulseInto.y>0.0||(pulseInto.z>0.0&&u.theme.x>0.0));
 if(kind==0&&pulseAge>-0.24&&pulseAge<1.1&&(pulseInto.y>0.0||pulseInto.z>0.0)){
  let world=fieldUV*2.0-1.0;let shard=shardAt(world);
  let edge=shard.z;let tilt=shardHash(shard.xy*31.0)*2.0-1.0;
  let facing=max(dot(normalize(vec3<f32>(tilt*0.75,1)),light),0.0);
  // Each facet freezes the colour under its centre, then goes in its own time.
  let life=mix(0.34,0.62,pulseInto.y)+0.42*shard.w;
  let gone=smoothstep(life*0.45,life,pulseAge)*0.55;
  let whole=smoothstep(gone,gone+0.03,edge)*smoothstep(0.0,0.05,pulseAge)*crystal;
  let frozen=flowDye[u32(clamp((shard.y*0.5+0.5)*u.material.w,0.0,u.material.w-1.0))*u32(u.material.w)
    +u32(clamp((shard.x*0.5+0.5)*u.material.w,0.0,u.material.w-1.0))].rgb;
  let glass=(clamp(frozen,vec3<f32>(0),vec3<f32>(1.5))*0.75+0.10)*(0.25+1.25*facing*facing)
    +spectral(shard.w*0.5+dot(world-shard.xy,tilt)*2.2+0.1)*(0.10+0.30*pow(facing,6.0))
    +vec3<f32>(0.75,0.85,1.0)*(1.0-smoothstep(gone+0.01,gone+0.055,edge))*0.45;
  background=mix(background,1.0-exp(-glass*${PARCEL_RENDER_POLICY.exposure}),whole*mix(1.0,0.5,scene.w));
  lifted=mix(lifted,lifted*(0.55+0.95*facing)+0.10*spectral(shard.w+0.2)*facing,whole*0.75);
  // Before particles break away, cracks run ahead through whatever is there.
  let crack=pulseInto.z*smoothstep(-0.24,0.0,pulseAge)*(1.0-smoothstep(0.05,0.3,pulseAge))
    *(1.0-smoothstep(0.015,0.02+0.07*smoothstep(-0.24,0.05,pulseAge),edge));
  lifted*=1.0-0.9*crack;background*=1.0-0.9*crack;
 }
 return vec4<f32>(mix(background,max(lifted,vec3<f32>(0.012)),coverage),1);
}
struct Surface { @location(0) color:vec4<f32>, @location(1) trail:vec4<f32> }
@fragment fn fs(in:Out)->@location(0) vec4<f32> { return shade(in); }
@fragment fn fsTrail(in:Out)->Surface {
 // Particles leave fading paths, as the standalone particle page did; other materials leave none.
 let previous=textureSampleLevel(trailField,imageSampler,in.uv,0.0).rgb*u.trail.x*u.theme.z;
 let color=vec4<f32>(max(shade(in).rgb,previous),1);
 return Surface(color,color);
}
`;
function createParcelRenderer(device, canvas, format, count, parcels, waves, grid, flow) {
  const uniform = device.createBuffer({
    label: 'Cycle parcel rendering uniforms',
    size: 96,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const magneticField = device.createBuffer({
    label: 'Cycle magnetic lighting',
    size: grid * grid * 16,
    usage: GPUBufferUsage.STORAGE,
  });
  const magneticLighting = device.createComputePipeline({
    label: 'Fawn magnetic height and slope', layout: 'auto',
    compute: { module: device.createShaderModule({ code: MAGNETIC_LIGHTING }), entryPoint: 'main' },
  });
  const magneticGroups = waves.map(wave => device.createBindGroup({
    layout: magneticLighting.getBindGroupLayout(0),
    entries: [uniform, wave, magneticField].map((buffer, binding) => ({ binding, resource: { buffer } })),
  }));
  const blend = {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  };
  // Pure magnetic lighting uses live wave relief; only pigment/density moments contribute.
  // Both pipelines are prepared once. Blends restore geometry moments on their first frame.
  const splats = [PARCEL_SPLATS, MAGNETIC_SPLATS].map((code, magnetic) => {
    const module = device.createShaderModule({ label: 'Fawn parcel splats', code });
    return device.createRenderPipeline({
      label: magnetic ? 'Fawn magnetic pigment' : 'Fawn moving material',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets:
        Array.from({ length: magnetic ? 1 : 2 }, () => ({ format: 'rgba16float', blend })) },
      primitive: { topology: 'triangle-strip' },
    });
  });
  const lighting = device.createShaderModule({
    label: 'Fawn parcel surface lighting',
    code: PARCEL_SURFACE,
  });
  const surfaces = ['fs', 'fsTrail'].map((entryPoint, trailsEnabled) => device.createRenderPipeline({
    label: trailsEnabled ? 'Fawn full canvas with particle trails' : 'Fawn full canvas surface',
    layout: 'auto',
    vertex: { module: lighting, entryPoint: 'vs' },
    fragment: { module: lighting, entryPoint, targets: trailsEnabled ? [{ format }, { format: 'rgba16float' }] : [{ format }] },
    primitive: { topology: 'triangle-strip' },
  }));
  // The settled variants arrive in the background; the general surface draws until then.
  const settled = [];
  let alive = true;
  for (const kind of [1, 2, 3]) device.createRenderPipelineAsync({
    label: `Fawn settled surface ${kind}`, layout: 'auto',
    vertex: { module: lighting, entryPoint: 'vs' },
    fragment: { module: lighting, entryPoint: 'fs', constants: { kind }, targets: [{ format }] },
    primitive: { topology: 'triangle-strip' },
  }).then(pipeline => { if (alive) { settled[kind] = { pipeline }; bindSettled(settled[kind]); } }, () => {});
  function bindSettled(surface) {
    surface.groups = flow.dyes.map(dye => surfaceGroup(surface.pipeline, dye));
  }
  function surfaceGroup(pipeline, dye, trail = null) {
    const entries = [
      { binding: 0, resource: { buffer: uniform } },
      { binding: 1, resource: sampler },
      { binding: 2, resource: textureViews[0] },
      { binding: 3, resource: textureViews[1] },
      { binding: 4, resource: { buffer: magneticField } },
      { binding: 5, resource: { buffer: dye } },
      { binding: 6, resource: { buffer: flow.silk } },
    ];
    if (trail) entries.push({ binding: 7, resource: trail });
    return device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
  }
  const groups = splats.map(pipeline => parcels.map((buffer) =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 1, resource: { buffer } },
      ],
    }),
  ));
  const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  let textures = [],
    trails = [],
    textureViews = [],
    trailViews = [],
    trailIndex = 0,
    haveTrail = false,
    lastTime = null,
    portrait = 0,
    resolve;
  function resize() {
    [...textures, ...trails].forEach((t) => t.destroy());
    trails = [0, 1].map((i) => device.createTexture({
      label: `Cycle particle trail ${i}`,
      size: [canvas.width, canvas.height],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    }));
    trailIndex = 0;
    haveTrail = false;
    textures = ['color', 'geometry'].map((kind) =>
      device.createTexture({
        label: `Cycle parcel ${kind} moments`,
        size: [canvas.width, canvas.height],
        format: 'rgba16float',
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      }),
    );
    textureViews = textures.map(texture => texture.createView());
    trailViews = trails.map(texture => texture.createView());
    resolve = surfaces.map((surface, trailsEnabled) => flow.dyes.map(dye =>
      (trailsEnabled ? trailViews : [null]).map(trail => surfaceGroup(surface, dye, trail))));
    settled.forEach(bindSettled);
  }
  function draw(encoder, view, index, weights, time, shimmerTime = time, waveIndex = 0, dyeIndex = 0,
    shape = 0, markArea = 1, live = false, arriving = -1) {
    const side = Math.max(canvas.clientWidth, canvas.clientHeight, 1);
    // Gathered material is denser; smaller footprints retain detail and avoid heavy overdraw.
    const spacing = 2 / Math.sqrt(count);
    const formedRadius = spacing * Math.sqrt(markArea) * PARCEL_RENDER_POLICY.formedRadiusCells;
    const fluidRadius = spacing * PARCEL_RENDER_POLICY.fluidRadiusCells;
    const particleRadius = (PARCEL_RENDER_POLICY.particleRadiusPx * 2) / side;
    const freeRadius = fluidRadius + (particleRadius - fluidRadius) * weights.particles;
    const radius = freeRadius + (Math.min(freeRadius, formedRadius) - freeRadius) * shape;
    // Particles are drawn at full resolution whenever any are in view.
    const smallest = weights.particles > 0 ? particleRadius : fluidRadius + (Math.min(fluidRadius, formedRadius) - fluidRadius) * shape;
    const wanted = PARCEL_RENDER_POLICY.splatRadiusTexels / (smallest * Math.max(canvas.width, canvas.height) * 0.5);
    const level = Math.max(PARCEL_RENDER_POLICY.minimumSplatScale,
      Math.min(1, Math.ceil(wanted * PARCEL_RENDER_POLICY.splatLevels) / PARCEL_RENDER_POLICY.splatLevels));
    const splatSize = [Math.ceil(canvas.width * level), Math.ceil(canvas.height * level)];
    const normalization = Math.min(1, PARCEL_RENDER_POLICY.accumulationCapacity / count);
    const trailRetention = haveTrail ? Math.exp(-Math.max(0, time - lastTime) / PARCEL_RENDER_POLICY.particleTrailS) : 0;
    const settle = 1 - Math.exp(-Math.max(0, time - (lastTime ?? time)) / PARCEL_RENDER_POLICY.portraitSettleS);
    portrait += (Number(live) - portrait) * settle;
    lastTime = time;
    device.queue.writeBuffer(
      uniform,
      0,
      new Float32Array([
        ...FawnFormation.viewport(canvas),
        radius,
        normalization,
        1 / canvas.width,
        1 / canvas.height,
        Math.max(canvas.width, canvas.height),
        time,
        ...packSceneWeights(weights),
        shape,
        shimmerTime,
        particleRadius,
        fluidRadius,
        grid,
        trailRetention,
        portrait * shape,
        formedRadius,
        arriving,
        splatSize[0] / canvas.width, splatSize[1] / canvas.height, 0, 0,
      ]),
    );
    if (weights.wave > 0) {
      const lightingPass = encoder.beginComputePass({ label: 'Fawn magnetic height and slope' });
      lightingPass.setPipeline(magneticLighting);
      lightingPass.setBindGroup(0, magneticGroups[waveIndex]);
      const groupsPerSide = Math.ceil(grid / WORKGROUP_SIZE);
      lightingPass.dispatchWorkgroups(groupsPerSide, groupsPerSide);
      lightingPass.end();
    }
    const magnetic = weights.wave === 1 ? 1 : 0;
    // Free silk hides every parcel, so nothing needs to be splatted under it.
    const still = arriving < 0 ? (weights.flow === 1 ? (shape <= 0.02 ? 1 : 2) : magnetic ? 3 : 0) : 0;
    const surface = settled[still];
    if (!surface || still !== 1) splat(encoder, index, magnetic, splatSize);
    const trail = weights.particles > 0 ? 1 : 0;
    const colorAttachments = [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }];
    if (trail) colorAttachments.push({
      view: trailViews[1 - trailIndex], loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0],
    });
    const output = encoder.beginRenderPass({
      label: 'Fawn full canvas lighting',
      colorAttachments,
    });
    output.setPipeline(surface?.pipeline ?? surfaces[trail]);
    output.setBindGroup(0, surface?.groups[dyeIndex] ?? resolve[trail][dyeIndex][trail ? trailIndex : 0]);
    output.draw(4);
    output.end();
    if (trail) trailIndex = 1 - trailIndex;
    haveTrail = Boolean(trail);
  }
  function splat(encoder, index, magnetic, [width, height]) {
    const pass = encoder.beginRenderPass({
      label: 'Fawn per-parcel material',
      colorAttachments: (magnetic ? textureViews.slice(0, 1) : textureViews).map((view) => ({
        view,
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: [0, 0, 0, 0],
      })),
    });
    pass.setViewport(0, 0, width, height, 0, 1);
    pass.setPipeline(splats[magnetic]);
    pass.setBindGroup(0, groups[magnetic][index]);
    pass.draw(4, count);
    pass.end();
  }
  resize();
  return {
    resize,
    draw,
    destroy() {
      alive = false;
      uniform.destroy();
      magneticField.destroy();
      [...textures, ...trails].forEach((t) => t.destroy());
    },
  };
}
export { PARCEL_RENDER_POLICY, PARCEL_SPLATS, PARCEL_SURFACE, createParcelRenderer };
