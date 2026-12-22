import { SCENE_PULSE_WGSL } from './fawn-scenes.js';
// Persistent moving material. Formation steers momentum, never projects positions onto a mask.
const PARCEL_POLICY = Object.freeze({
  version: 14,
  pulseKick: 0.9,
  shardSpeed: 0.75,
  strideFloats: 16,
  workgroup: 128,
  targetGrid: 384,
  speedLimit: 1.75,
  fieldSpeed: 12,
  velocityResponse: 12,
  particleVelocityResponse: 2,
  particleDriftGain: 0.6,
  particleFormationGain: 4,
  magneticFormationGain: 2.5,
  magneticPull: 0.4,
  pressSweep: 0.8,
  pressResponse: 10,
  pressResponseSpeed: Object.freeze([0.3, 1.2]),
  pressSweepRadius: 0.2,
  formedParticleField: 0.28,
  maxGatheredOrbit: 0.035,
  particleReleaseSpring: 0.35,
  particleReleaseDecay: 1,
  colorResponse: 3,
  formationSpring: 28,
  formationSwirl: 0.6,
  guideGrid: 13,
  guideTravelS: 0.32,
  maxGuideTravel: 0.085,
  formationCirculation: 0.15,
  formationPigmentRetention: 0.85,
  formationDrag: 0.8,
  formationFieldResponse: 8,
  boundarySpring: 128,
  boundaryReach: 0.08,
  releaseSpring: 9,
  releaseResponse: 2,
  releaseDistance: 0.12,
  pressSwirl: 7,
  pressReach: 0.35,
  boundaryBand: 0.025,
  particleBoundaryBand: 0.08,
  portraitDeformation: 0.3,
  portraitColorResponse: 14,
  portraitSpring: Object.freeze([5, 1]),
  portraitArrivalSpring: 0.06,
  portraitCatchUp: Object.freeze([0.06, 0.4]),
  portraitScatter: 0.007,
  worldEdge: 1.65,
  initialRadius: 1.65,
});
const PARCEL_STRUCT = `struct Parcel {
 pos:vec2<f32>, vel:vec2<f32>, color:vec4<f32>, material:vec4<f32>,
 home:vec2<f32>, formation:vec2<f32>
}`;
const PARCEL_UPDATE = `
${PARCEL_STRUCT}
struct Params { grid: vec4<f32>, theme: vec4<f32>, pointer: vec4<f32>, burst: vec4<f32>, view: vec4<f32> }
@group(0) @binding(0) var<uniform> u: Params;
@group(0) @binding(1) var<storage,read> src: array<Parcel>;
@group(0) @binding(2) var<storage,read_write> dst: array<Parcel>;
@group(0) @binding(3) var<storage,read> goals: array<vec4<f32>>;
@group(0) @binding(4) var<storage,read> flowVelocity: array<vec4<f32>>;
@group(0) @binding(5) var<storage,read> flowDye: array<vec4<f32>>;
@group(0) @binding(6) var<storage,read> waveSurface: array<vec4<f32>>;
@group(0) @binding(7) var<storage,read> flowCurl: array<vec4<f32>>;
@group(0) @binding(8) var<storage,read_write> logoBoundary: array<vec4<f32>>;
fn mark_at(pos:vec2<f32>)->vec4<f32> {
 let size=${PARCEL_POLICY.targetGrid}.0;
 let p=clamp((pos*0.5+0.5)*size-0.5,vec2<f32>(0),vec2<f32>(size-1));
 let b=vec2<u32>(floor(p));let f=fract(p);let edge=u32(size)-1u;
 let q=min(b+vec2<u32>(1),vec2<u32>(edge));
 let mark=mix(mix(logoBoundary[b.y*u32(size)+b.x],logoBoundary[b.y*u32(size)+q.x],f.x),
   mix(logoBoundary[q.y*u32(size)+b.x],logoBoundary[q.y*u32(size)+q.x],f.x),f.y);
 return vec4<f32>(mark.xyz,mark.w*2.0);
}
// A camera portrait stores 2 plus a 7-bit-per-channel colour where artwork stores its mask.
fn portrait_at(pos:vec2<f32>)->vec4<f32> {
 let size=${PARCEL_POLICY.targetGrid}u;
 let p=vec2<u32>(clamp((pos*0.5+0.5)*f32(size),vec2<f32>(0),vec2<f32>(f32(size)-1.0)));
 let stored=logoBoundary[p.y*size+p.x].z;
 if(stored<2.0){return vec4<f32>(0);}
 let packed=u32(stored)-2u;
 return vec4<f32>(vec3<f32>(vec3<u32>(packed>>14u,packed>>7u,packed)&vec3<u32>(127u))/127.0,1);
}
${SCENE_PULSE_WGSL}
fn cell(p:vec2<i32>)->u32 {
 let q=clamp(p,vec2<i32>(0),vec2<i32>(i32(u.grid.x)-1));return u32(q.y)*u32(u.grid.x)+u32(q.x);
}
fn flow_at(pos:vec2<f32>)->vec4<f32> {
 let p=clamp((pos*0.5+0.5)*u.grid.x-0.5,vec2<f32>(0),vec2<f32>(u.grid.x-1));let b=vec2<i32>(floor(p));let f=fract(p);
 return mix(mix(flowVelocity[cell(b)],flowVelocity[cell(b+vec2<i32>(1,0))],f.x),
   mix(flowVelocity[cell(b+vec2<i32>(0,1))],flowVelocity[cell(b+vec2<i32>(1,1))],f.x),f.y);
}
fn wave_at(pos:vec2<f32>)->vec4<f32> {
 let p=clamp((pos*0.5+0.5)*u.grid.x-0.5,vec2<f32>(0),vec2<f32>(u.grid.x-1));let b=vec2<i32>(floor(p));let f=fract(p);
 return mix(mix(waveSurface[cell(b)],waveSurface[cell(b+vec2<i32>(1,0))],f.x),
   mix(waveSurface[cell(b+vec2<i32>(0,1))],waveSurface[cell(b+vec2<i32>(1,1))],f.x),f.y);
}
fn particle_flow(pos:vec2<f32>)->vec2<f32> {
 let angle=pos*1.5707963;let wave=pos*2.0+vec2<f32>(u.grid.w*0.2,-u.grid.w*0.16);
 let modulation=1.0+0.35*sin(wave.x)*sin(wave.y);
 return vec2<f32>(cos(angle.x)*(-1.5707963*sin(angle.y)*modulation+cos(angle.y)*0.7*sin(wave.x)*cos(wave.y)),
   cos(angle.y)*(1.5707963*sin(angle.x)*modulation-cos(angle.x)*0.7*cos(wave.x)*sin(wave.y)))*0.045*${PARCEL_POLICY.fieldSpeed}.0;
}
// The standalone particle page's galaxy in screen-normalized coordinates, with a firmer inward
// pull so it stays a spiralling disc, and soft screen walls; returned as a world velocity.
fn particle_spiral(pos:vec2<f32>)->vec2<f32> {
 let q=pos/u.view.xy;let radius=max(length(q),0.001);let orbit=vec2<f32>(-q.y,q.x)/radius;
 var field=orbit*(0.020+0.034*(1.0-smoothstep(0.18,1.05,radius)))
   -q/radius*(0.014+0.03*(1.0-smoothstep(0.24,1.08,radius)));
 field-=sign(q)*smoothstep(vec2<f32>(0.80),vec2<f32>(0.98),abs(q))*0.09;
 return field/0.024*u.view.xy;
}
fn velocity_at(pos:vec2<f32>)->vec2<f32> {
 var v=vec2<f32>(0);
 // Keep the orbital field active as the particles gather.
 let free=scene.z*mix(1.0,${PARCEL_POLICY.formedParticleField},scene.w);
 if(scene.x>0.0){v+=flow_at(pos).xy*2.0*scene.x;}
 if(scene.y>0.0){
  let delta=2.0/u.grid.x;
  let gradient=vec2<f32>(wave_at(pos+vec2<f32>(delta,0)).x-wave_at(pos-vec2<f32>(delta,0)).x,
    wave_at(pos+vec2<f32>(0,delta)).x-wave_at(pos-vec2<f32>(0,delta)).x)*u.grid.x*0.025;
  // Material circulates around the magnets and is drawn into them, leaving no stray fluid between;
  // the forming mark keeps the circulation but not the pull, so it stays one whole film.
  v+=(vec2<f32>(-gradient.y,gradient.x)+gradient*${PARCEL_POLICY.magneticPull}*(1.0-scene.w))*scene.y;
 }
 let drift=${PARCEL_POLICY.particleDriftGain}*free
   +${PARCEL_POLICY.formationCirculation}*scene.w*scene.x;
 if(drift>0.0){v+=particle_flow(pos)*drift;}
 if(free>0.0){v+=particle_spiral(pos)*free;}
 // The outer boundary is circular and outside every supported viewport, not a visible box.
 v-=pos/max(length(pos),0.001)*smoothstep(1.45,${PARCEL_POLICY.worldEdge},length(pos))*0.35;
 return v/max(1.0,length(v)/${PARCEL_POLICY.speedLimit});
}
// The tail of the logo buffer holds a coarse displacement field. Neighboring
// sites ride the same current, preserving fine features as the whole mark bends.
const guideSide=${PARCEL_POLICY.guideGrid}u;
const guideBase=${PARCEL_POLICY.targetGrid ** 2}u;
@compute @workgroup_size(64)
fn advectGuides(@builtin(global_invocation_id) gid:vec3<u32>){
 let i=gid.x;if(i>=guideSide*guideSide){return;}
 let rest=vec2<f32>(f32(i%guideSide),f32(i/guideSide))*2.0/f32(guideSide-1u)-1.0;
 let prev=logoBoundary[guideBase+i].xy;
 enterScene(rest+prev,u.theme,u.grid.w,u.grid.y);
 let current=velocity_at(rest+prev);
 let travel=current*${PARCEL_POLICY.guideTravelS};
 let bounded=travel/max(1.0,length(travel)/${PARCEL_POLICY.maxGuideTravel});
 let offset=mix(prev,bounded,1.0-exp(-u.grid.z/${PARCEL_POLICY.guideTravelS}));
 logoBoundary[guideBase+i]=vec4<f32>(offset,0,0);
}
fn guideOffset(pos:vec2<f32>)->vec2<f32>{
 let q=clamp(pos*0.5+0.5,vec2<f32>(0),vec2<f32>(1))*f32(guideSide-1u);
 let a=min(vec2<u32>(floor(q)),vec2<u32>(guideSide-2u));
 let t=q-vec2<f32>(a);let i=guideBase+a.y*guideSide+a.x;
 return mix(mix(logoBoundary[i].xy,logoBoundary[i+1u].xy,t.x),
   mix(logoBoundary[i+guideSide].xy,logoBoundary[i+guideSide+1u].xy,t.x),t.y);
}
fn hand_at(pos:vec2<f32>)->vec2<f32> {
 let pointerDelta=u.pointer.xy-pos;
 let reach=0.012/max(dot(pointerDelta,pointerDelta),0.018);
 // Magnets attract and Particles repel; where they cancel mid-blend a held press swirls instead.
 let swirl=u.pointer.w*min(scene.y,scene.z)*${PARCEL_POLICY.pressSwirl}.0;
 var v=(pointerDelta*u.pointer.z*(scene.y+scene.z)+vec2<f32>(-pointerDelta.y,pointerDelta.x)*swirl)*reach;
 // A held drag sweeps nearby magnetic and particle material along with the hand.
 v+=u.view.zw*${PARCEL_POLICY.pressSweep}*(scene.y+scene.z)
   *exp(-dot(pointerDelta,pointerDelta)/(${PARCEL_POLICY.pressSweepRadius}*${PARCEL_POLICY.pressSweepRadius}));
 return v/max(1.0,length(v)/${PARCEL_POLICY.speedLimit});
}
fn spectral(phase:f32)->vec3<f32> { return 0.5+0.5*cos(vec3<f32>(0,2,4)+phase*6.28318); }
@compute @workgroup_size(${PARCEL_POLICY.workgroup})
fn main(@builtin(global_invocation_id) gid:vec3<u32>) {
 let i=gid.x;if(i>=arrayLength(&src)){return;}
 var p=src[i];let dt=u.grid.z;let shape=u.theme.w;
 enterScene(p.pos,u.theme,u.grid.w,u.grid.y);
 let hash=(i*1664525u+1013904223u)^(i>>9u);
 let v0=velocity_at(p.pos);let midpoint=p.pos+v0*(dt*0.5);
 var targetVelocity=velocity_at(midpoint);
 targetVelocity/=max(1.0,length(targetVelocity)/${PARCEL_POLICY.speedLimit});
 // The front of a scene change shoves material outward as it converts it.
 targetVelocity+=p.pos/max(length(p.pos),0.05)*pulseRim*${PARCEL_POLICY.pulseKick};
 // Turning to particles, the material breaks: each shard leaves as one piece, then crumbles.
 if(pulseInto.z>0.0&&pulseAge>-0.03&&pulseAge<0.55){
  let shard=shardAt(p.pos);let heading=shard.w*6.2831853;
  let away=normalize(p.pos+0.0001)*0.55+vec2<f32>(cos(heading),sin(heading));
  targetVelocity+=away*${PARCEL_POLICY.shardSpeed}*(0.4+shard.w)*smoothstep(-0.03,0.05,pulseAge)*(1.0-smoothstep(0.12,0.55,pulseAge));
 }
 if(u.burst.z>0.0){
  let away=p.pos-u.burst.xy;let distance=length(away);
  // Coincident gathered parcels need distinct directions when the magnet releases.
  let angle=f32(hash&65535u)/65535.0*6.2831853;
  let direction=select(vec2<f32>(cos(angle),sin(angle)),away/max(distance,0.00001),distance>0.005);
  targetVelocity+=direction*u.burst.z*(1.0-smoothstep(0.0,u.burst.w,distance));
  targetVelocity/=max(1.0,length(targetVelocity)/${PARCEL_POLICY.speedLimit});
 }
 // The outline is a soft restoring force: material may cross it and flow back.
 var before=vec4<f32>(0,0,0,1);
 // Sites are ordered by row. Scale the displacement to the on-screen mark.
 let lastSite=arrayLength(&goals)-1u;
 // Above 0 is a live portrait; below 0 eases the parcels back to the artwork.
 let live=max(0.0,goals[0].w);let returning=max(0.0,-goals[0].w);
 let deformation=shape*min(1.0,goals[lastSite].y-goals[0].y)*mix(1.0,${PARCEL_POLICY.portraitDeformation},live);
 if(shape>0.0){before=mark_at(p.pos-deformation*guideOffset(p.pos));}
 let inward=before.xy/max(length(before.xy),0.000001);
 let velocityResponse=mix(${PARCEL_POLICY.velocityResponse}.0,${PARCEL_POLICY.particleVelocityResponse},scene.z);
 // Stratify the slots in the silhouette. Cycle counts are powers of two, so
 // an odd multiplier visits every parcel index once, including at low counts.
 let count=arrayLength(&src);
 let rank=(i*2654435761u)&(count-1u);
 let site=goals[min(u32((f32(rank)+0.5)*f32(arrayLength(&goals))/f32(count)),arrayLength(&goals)-1u)];
 var goal=site.xy;
 if(shape>0.0){
  // Several parcels share each live site; spread them so skin and cloth have no gaps.
  let around=f32((hash>>8u)&65535u)*(6.2831853/65535.0);
  goal+=live*vec2<f32>(cos(around),sin(around))*sqrt(f32((hash>>3u)&1023u)/1023.0)*${PARCEL_POLICY.portraitScatter};
  goal+=deformation*guideOffset(site.xy);
  if(scene.z>0.0){
   // Orbit within the thickness of this feature, at the local galaxy's angular speed.
   let radius=min(site.z*0.5,${PARCEL_POLICY.maxGatheredOrbit});
   let omega=clamp(length(particle_spiral(site.xy))/max(length(site.xy),0.05),0.8,4.0);
   let angle=f32(hash&65535u)*(6.2831853/65535.0)+u.grid.w*omega;
   goal+=vec2<f32>(cos(angle),sin(angle))*radius*shape*scene.z;
  }
 }
 let arrival=0.35+1.65*f32((hash>>16u)&65535u)/65535.0;
 let boundaryBand=mix(${PARCEL_POLICY.boundaryBand},${PARCEL_POLICY.particleBoundaryBand},scene.z);
 let inside=smoothstep(-boundaryBand,0.0,before.w);
 // Recruit distant parcels strongly. Inside the mark allow free travel around
 // each guide before its spring tightens, weighted by the thickness of this part.
 let room=clamp(site.z*0.60,0.004,0.05);
 let guideDistance=length(goal-p.pos);
 let pull=mix(1.0,smoothstep(room*0.2,room,guideDistance),inside);
 // Remember release until the material has spread; a zero shape must not leave it clumped.
 let previous=p.formation.x;
 var release=min(1.0,p.formation.y+max(0.0,previous-shape));
 let homeDistance=length(p.home-p.pos);
 let arrived=1.0-smoothstep(0.0,${PARCEL_POLICY.releaseDistance},homeDistance);
 release*=exp(-dt*(${PARCEL_POLICY.releaseResponse}.0*(arrived+shape)
   +${PARCEL_POLICY.particleReleaseDecay}.0*scene.z));
 let releaseWeight=release*(1.0-shape);
 // Material under a held press follows the hand; formation and return resume on release.
 let held=u.pointer.w*(1.0-smoothstep(0.0,${PARCEL_POLICY.pressReach},length(u.pointer.xy-p.pos)));
 // Particles retain their free-flight momentum longer before the gather force builds.
 let gather=shape*mix(1.0,shape,scene.z)*(1.0-held);
 let spring=${PARCEL_POLICY.formationSpring}.0*arrival*gather*pull*(scene.x
   +${PARCEL_POLICY.magneticFormationGain}*scene.y+${PARCEL_POLICY.particleFormationGain}.0*scene.z)
   // Keep up with a moving person nearby; distant material still streams in.
   // A new portrait gathers slowly: its sites carry the arrival from just above 0 to 1.
   *select(mix(1.0,${PARCEL_POLICY.portraitArrivalSpring},returning),mix(${PARCEL_POLICY.portraitArrivalSpring},mix(${PARCEL_POLICY.portraitSpring[0]}.0,${PARCEL_POLICY.portraitSpring[1]}.0,
     smoothstep(${PARCEL_POLICY.portraitCatchUp.join(',')},guideDistance)),live),live>0.0);
 // Material spirals in while the live field keeps carrying it, rather than taking straight lines.
 let toGoal=goal-p.pos;
 // The outline only catches material that has reached it; distant material is not squeezed inward.
 let edge=max(0.0,-before.w)*(1.0-smoothstep(0.0,${PARCEL_POLICY.boundaryReach},-before.w));
 // Released particles disperse on their own momentum and field instead of retracing home.
 let spread=${PARCEL_POLICY.releaseSpring}.0*releaseWeight*(1.0-held)
   *mix(1.0,${PARCEL_POLICY.particleReleaseSpring},scene.z);
 let fieldResponse=mix(velocityResponse,${PARCEL_POLICY.formationFieldResponse}.0,gather*(1.0-inside));
 // The hand acts quickly on every material, independent of the particles' slow field response.
 let hand=hand_at(p.pos);let handResponse=${PARCEL_POLICY.pressResponse}.0
   *smoothstep(${PARCEL_POLICY.pressResponseSpeed.join(',')},length(hand));
 // Deflect the outward field along the outline. The hand bypasses this
 // response so a drag can still tear a local opening in the moving silhouette.
 let rim=1.0-smoothstep(0.0,boundaryBand,abs(before.w));
 targetVelocity-=inward*min(0.0,dot(targetVelocity,inward))*rim*gather;
 // At the end of a streamline the site itself still follows the field. Let
 // the spring recover thin features rather than piling parcels on their rim.
 targetVelocity*=1.0-0.78*gather*smoothstep(room*0.5,room*1.5,guideDistance);
 let moving=targetVelocity+hand;let carried=moving/max(1.0,length(moving)/${PARCEL_POLICY.speedLimit});
 let response=fieldResponse+handResponse;
 let drag=response+${PARCEL_POLICY.formationDrag}*2.0*sqrt(spring+spread);
 let force=carried*response
   +(toGoal+vec2<f32>(-toGoal.y,toGoal.x)*${PARCEL_POLICY.formationSwirl}*(1.0-inside))*spring
   +(p.home-p.pos)*spread+inward*edge*${PARCEL_POLICY.boundarySpring}.0*gather;
 // Integrate a damped force through the retained velocity; no shape-dependent position edits.
 p.vel=mix(p.vel,force/max(drag,0.000001),1.0-exp(-drag*dt));
 p.vel/=max(1.0,length(p.vel)/${PARCEL_POLICY.speedLimit});
 p.pos+=p.vel*dt;
 p.formation=vec2<f32>(shape,release);
 let index=cell(vec2<i32>((p.pos*0.5+0.5)*u.grid.x));
 var dye=vec3<f32>(0);var flow=vec4<f32>(0);var film=vec4<f32>(0);var curl=0.0;
 if(scene.x>0.0){
  dye=clamp(flowDye[index].rgb,vec3<f32>(0),vec3<f32>(8));
  flow=flow_at(p.pos);curl=flowCurl[index].y;
 }
 var tilt=vec2<f32>(0);
 if(scene.y>0.0){
  film=wave_at(p.pos);let d=2.0/u.grid.x;
  tilt=-vec2<f32>(wave_at(p.pos+vec2<f32>(d,0)).x-wave_at(p.pos-vec2<f32>(d,0)).x,
    wave_at(p.pos+vec2<f32>(0,d)).x-wave_at(p.pos-vec2<f32>(0,d)).x)*u.grid.x*0.06;
 }
 let reflection=log(1.0+max(film.w,0.0));
 // Carry the iridescence the film shows here, so released particles keep its rainbow.
 let normal=normalize(vec3<f32>(tilt,1));
 let waveColor=spectral(film.x*0.34+reflection*0.14+pow(1.0-normal.z,3.0)*0.55
   +dot(normal.xy,vec2<f32>(0.4,-0.3))+u.grid.w*0.015);
 // Gathered fluid carries its colors instead of repainting every parcel from one small region.
 let carriedDye=mix(dye,p.color.rgb,shape*${PARCEL_POLICY.formationPigmentRetention});
 // Gathering film keeps its iridescence; released material takes the field's color again.
 let carriedFilm=mix(waveColor,p.color.rgb,shape*(1.0-release)*${PARCEL_POLICY.formationPigmentRetention});
 // The particle mark takes the original particle page's positional palette as it forms.
 let palette=vec3<f32>(0.55,0.64,0.63)+vec3<f32>(0.34,0.27,0.32)
   *cos(vec3<f32>(0.0,2.1,4.2)+(goal.x*0.65+goal.y*0.35)*3.14159);
 let particleColor=mix(p.color.rgb,palette,shape);
 var wantedColor=carriedDye*scene.x+carriedFilm*scene.y+particleColor*scene.z;
 var colorRate=${PARCEL_POLICY.colorResponse}.0;
 if(live>0.0){
  let portrait=portrait_at(p.pos-deformation*guideOffset(p.pos));
  wantedColor=mix(wantedColor,portrait.rgb,portrait.a*shape);
  colorRate=mix(colorRate,${PARCEL_POLICY.portraitColorResponse}.0,portrait.a*shape);
 }
 let wantedMaterial=vec4<f32>((dot(dye,vec3<f32>(0.333))+length(flow.xy)*0.18)*scene.x+film.x*scene.y,
   reflection,sign(curl)*log(1.0+abs(curl)),length(p.vel));
 let colorResponse=1.0-exp(-colorRate*dt);
 p.color=vec4<f32>(mix(p.color.rgb,wantedColor,colorResponse),1.0);
 p.material=clamp(mix(p.material,wantedMaterial,colorResponse),vec4<f32>(-8),vec4<f32>(8));
 dst[i]=p;
}
`;
function createParcelData(grid, seed, count = grid * grid) {
  const data = new Float32Array(count * PARCEL_POLICY.strideFloats);
  for (let i = 0; i < count; i++) {
    // A uniform disc with an offscreen boundary avoids showing a rectangular grid edge.
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    const radius = Math.sqrt((i + 0.5) / count) * PARCEL_POLICY.initialRadius;
    const x = Math.cos(angle) * radius,
      y = Math.sin(angle) * radius;
    const sx = (((x * 0.5 + 0.5) % 1) + 1) % 1,
      sy = (((y * 0.5 + 0.5) % 1) + 1) % 1;
    const cell = Math.floor(sy * grid) * grid + Math.floor(sx * grid);
    const color = Array.from(seed.dye.slice(cell * 4, cell * 4 + 3));
    const v = Array.from(seed.velocity.slice(cell * 4, cell * 4 + 2));
    const height = (color[0] + color[1] + color[2]) / 3 + Math.hypot(...v) * 0.18;
    data.set(
      [x, y, ...v.map((n) => n * 2), ...color, 1, height, 0, 0, Math.hypot(...v) * 2, x, y, 0, 0],
      i * PARCEL_POLICY.strideFloats,
    );
  }
  return data;
}
// Open on the finished mark: place each parcel on the site its shader rank selects.
function gatherParcelData(data, targets) {
  const count = data.length / PARCEL_POLICY.strideFloats, sites = targets.length / 4;
  const { base, span, phase } = FawnFormation.PALETTE;
  for (let i = 0; i < count; i++) {
    const at = i * PARCEL_POLICY.strideFloats, rank = Math.imul(i, 2654435761 | 0) & (count - 1);
    const site = Math.min(sites - 1, Math.floor((rank + 0.5) * sites / count)) * 4;
    const x = targets[site], y = targets[site + 1];
    data.set([x, y, 0, 0], at);
    for (let c = 0; c < 3; c++) data[at + 4 + c] = base[c] + span[c] * Math.cos(c * phase + (x * 0.65 + y * 0.35) * Math.PI);
    data[at + 14] = 1;
  }
  return data;
}
export { PARCEL_POLICY, PARCEL_STRUCT, PARCEL_UPDATE, createParcelData, gatherParcelData };
