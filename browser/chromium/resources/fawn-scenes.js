// Scene identity and cadence. Order also defines the WGSL theme.xyz uniform layout.
const SCENES = Object.freeze({
  flow: Object.freeze({ label: 'Flows', gesture: 'Drag to stir the dye', holdS: 8, next: 'wave', transitionS: 6 }),
  wave: Object.freeze({ label: 'Magnets', gesture: 'Hold to attract · release to scatter', holdS: 8, next: 'particles', transitionS: 6 }),
  particles: Object.freeze({ label: 'Particles', gesture: 'Press to push particles away · drag to sweep', holdS: 8, next: 'flow', transitionS: 6 }),
});
const SCENE_ORDER = Object.freeze(Object.keys(SCENES));

// A blend is a pulse travelling outward from the centre, not a crossfade: material belongs to
// the outgoing scene until the front reaches it and to the incoming scene behind it.
const PULSE = Object.freeze({ reach: 1.85, width: 0.16, rim: 0.06, shards: 9.5 });
// The arriving scene's index in SCENE_ORDER accompanies the weights, or -1 between blends.
const SCENE_PULSE_WGSL = `
var<private> scene:vec4<f32>;
var<private> pulseRim:f32;
// How far the front has passed this place, and what it is turning the material into.
var<private> pulseAge:f32;
var<private> pulseInto:vec3<f32>;
fn enterScene(pos:vec2<f32>,theme:vec4<f32>,time:f32,next:f32) {
 scene=theme;pulseRim=0.0;pulseAge=-10.0;pulseInto=vec3<f32>(0);
 if(next<0.0){return;}
 pulseInto=select(vec3<f32>(0),vec3<f32>(1),vec3<f32>(0,1,2)==vec3<f32>(next));
 let blend=dot(theme.xyz,pulseInto);
 let leaving=theme.xyz*(1.0-pulseInto);
 if(blend<=0.0||blend>=1.0){return;}
 let angle=atan2(pos.y,pos.x+0.000001);
 let distance=length(pos)*(1.0+0.07*sin(angle*3.0+time*0.7)+0.04*sin(angle*7.0-time*0.9));
 let front=blend*${PULSE.reach};
 pulseAge=front-distance;
 let arrived=smoothstep(0.0,${PULSE.width},pulseAge);
 scene=vec4<f32>(mix(leaving/(1.0-blend),pulseInto,arrived),theme.w);
 let offset=(distance-front+${PULSE.width / 2})/${PULSE.rim};
 pulseRim=exp(-offset*offset)*smoothstep(0.0,0.02,blend)*(1.0-smoothstep(0.8,1.0,blend));
}
// Irregular facets: xy is the facet's centre, z the distance to its edge, w a random value.
fn shardHash(p:vec2<f32>)->vec2<f32> {
 let q=fract(p*vec2<f32>(0.1031,0.1030)+vec2<f32>(0.71,0.113));let r=q+dot(q,q.yx+33.33);
 return fract(vec2<f32>((r.x+r.y)*r.x,(r.x+r.y)*r.y)*17.0);
}
fn shardAt(pos:vec2<f32>)->vec4<f32> {
 let p=pos*${PULSE.shards}+40.0;let base=floor(p);
 var nearest=8.0;var second=8.0;var center=p;
 for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){
  let c=base+vec2<f32>(f32(x),f32(y));let q=c+0.12+0.76*shardHash(c);let d=length(q-p);
  if(d<nearest){second=nearest;nearest=d;center=q;}else if(d<second){second=d;}
 }}
 return vec4<f32>((center-40.0)/${PULSE.shards},(second-nearest)*0.5,shardHash(floor(center)+7.0).x);
}
`;

// One set of named weights drives input, parcel forces, and surface appearance.
function sceneWeights(effect, next, blend, transitioning) {
  return Object.fromEntries(SCENE_ORDER.map((id) => [id,
    (id === effect ? 1 - blend : 0) + (transitioning && id === next ? blend : 0),
  ]));
}

// Pack only at the GPU boundary; callers use weights.flow / .wave / .particles.
function packSceneWeights(weights) {
  return SCENE_ORDER.map((id) => weights[id]);
}

export { PULSE, SCENE_PULSE_WGSL, SCENES, SCENE_ORDER, sceneWeights, packSceneWeights };
