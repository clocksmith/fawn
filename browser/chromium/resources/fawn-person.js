// Find people in a camera frame with a small network on the page's own GPU device.
// The graph and weights come from fawn-person.bin (scripts/build-fawn-person.mjs).
const INPUT_SIZE = 256;
const ACTIVATE = {
  '': 'x', relu: 'max(x,vec4<f32>(0))', sigmoid: '1.0/(1.0+exp(-x))',
  hardswish: 'x*clamp(x+3.0,vec4<f32>(0),vec4<f32>(6))/6.0',
};
const quads = channels => Math.ceil(channels / 4);

// Tensors are rows of vec4 channel groups. Every program writes one output texel group.
function program(step, shapes) {
  const [h, w, c] = shapes[step.out], [ih, iw, ic] = shapes[step.in[0]];
  const n = quads(c), m = quads(ic);
  const act = `fn act(x:vec4<f32>)->vec4<f32>{return ${ACTIVATE[step.act]};}`;
  const source = `@group(0) @binding(0) var<storage,read> a:array<vec4<f32>>;`;
  const target = `@group(0) @binding(1) var<storage,read_write> result:array<vec4<f32>>;`;
  const weights = `@group(0) @binding(2) var<storage,read> weight:array<vec4<f32>>;`;
  const main = (body, workgroup = '8,8') => `@compute @workgroup_size(${workgroup}) fn main(@builtin(global_invocation_id) g:vec3<u32>){
 if(g.x>=${w}u||g.y>=${h}u||g.z>=${n}u){return;}
 let y=i32(g.y);let x=i32(g.x);let z=i32(g.z);var sum=vec4<f32>(0);
 ${body}
 result[(y*${w}+x)*${n}+z]=act(sum);}`;
  const size = [Math.ceil(w / 8), Math.ceil(h / 8), n];
  const k = step.kernel, s = step.stride;
  const before = (input, out) => Math.floor(Math.max(0, (out - 1) * s + k - input) / 2);
  const taps = inner => `for(var ky=0;ky<${k};ky++){let sy=y*${s}+ky-${before(ih, h)};if(sy<0||sy>=${ih}){continue;}
  for(var kx=0;kx<${k};kx++){let sx=x*${s}+kx-${before(iw, w)};if(sx<0||sx>=${iw}){continue;}
   let at=(sy*${iw}+sx)*${m};let tap=ky*${k}+kx;${inner}}}`;
  if (step.op === 'conv') return { size, code: [source, target, weights, act, main(`${taps(`
   for(var i=0;i<${m};i++){let v=a[at+i];let q=((z*${k * k}+tap)*${m}+i)*4;
    sum+=vec4<f32>(dot(weight[q],v),dot(weight[q+1],v),dot(weight[q+2],v),dot(weight[q+3],v));}`)}
   sum+=weight[${n * k * k * m * 4}+z];`)].join('\n') };
  if (step.op === 'depthwise') return { size, code: [source, target, weights, act,
    main(`${taps(`sum+=a[at+z]*weight[tap*${n}+z];`)}sum+=weight[${k * k * n}+z];`)].join('\n') };
  if (step.op === 'add' || step.op === 'mul') {
    const [bh, bw] = shapes[step.in[1]];
    const pick = (name, th, tw) => (th === 1 && tw === 1 ? `${name}[z]` : `${name}[(y*${tw}+x)*${n}+z]`);
    return { size, code: [source, target, weights.replace('weight', 'b'), act,
      main(`sum=${pick('a', ih, iw)}${step.op === 'add' ? '+' : '*'}${pick('b', bh, bw)};`)].join('\n') };
  }
  if (step.op === 'activate') return { size, code: [source, target, act, main(`sum=a[(y*${w}+x)*${n}+z];`)].join('\n') };
  if (step.op === 'pool') return { size: [1, 1, n], code: [source, target, act,
    main(`for(var i=0;i<${ih * iw};i++){sum+=a[i*${m}+z];}sum/=${ih * iw}.0;`, '1')].join('\n') };
  if (step.op === 'resize') return { size, code: [source, target, act, main(`
   let p=clamp((vec2<f32>(f32(x),f32(y))+0.5)*vec2<f32>(${iw / w},${ih / h})-0.5,vec2<f32>(0),vec2<f32>(${iw - 1},${ih - 1}));
   let b=vec2<i32>(p);let f=p-vec2<f32>(b);let q=min(b+1,vec2<i32>(${iw - 1},${ih - 1}));
   sum=mix(mix(a[(b.y*${iw}+b.x)*${m}+z],a[(b.y*${iw}+q.x)*${m}+z],f.x),
     mix(a[(q.y*${iw}+b.x)*${m}+z],a[(q.y*${iw}+q.x)*${m}+z],f.x),f.y);`)].join('\n') };
  // The last layer doubles the resolution. Pack four output pixels per word for readback.
  if (step.op === 'transpose') return { size: [Math.ceil(w / 32), Math.ceil(h / 8), 1], packed: true, code: `${source}
@group(0) @binding(1) var<storage,read_write> result:array<u32>;
${weights}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g:vec3<u32>){
 if(g.x>=${w / 4}u||g.y>=${h}u){return;}
 var word=vec4<f32>(0);
 for(var j=0u;j<4u;j++){let x=g.x*4u+j;let at=((g.y/2u)*${iw}u+x/2u)*${m}u;let tap=((g.y%2u)*2u+x%2u)*${m}u;
  var sum=weight[${4 * m}].x;for(var i=0u;i<${m}u;i++){sum+=dot(a[at+i],weight[tap+i]);}
  word[j]=1.0/(1.0+exp(-sum));}
 result[g.y*${w / 4}u+g.x]=pack4x8unorm(word);}` };
  throw Error(`Unsupported step ${step.op}`);
}

// Match each patch of the new frame against the previous one. Output: screens per second, y up.
const MOTION_GRID = 64, MOTION_CELL = INPUT_SIZE / MOTION_GRID;
const MOTION_WGSL = `
@group(0) @binding(0) var<storage,read> now:array<vec4<f32>>;
@group(0) @binding(1) var<storage,read> before:array<vec4<f32>>;
@group(0) @binding(2) var<storage,read_write> motion:array<vec4<f32>>;
@group(0) @binding(3) var<uniform> rate:vec4<f32>;
fn at(p:vec2<i32>)->u32 {let q=clamp(p,vec2<i32>(0),vec2<i32>(${INPUT_SIZE - 1}));return u32(q.y*${INPUT_SIZE}+q.x);}
fn difference(p:vec2<i32>,d:vec2<i32>)->f32 {
 var sum=0.0;
 for(var y=-2;y<=2;y++){for(var x=-2;x<=2;x++){
  let o=p+vec2<i32>(x,y)*2;sum+=dot(abs(now[at(o)].rgb-before[at(o-d)].rgb),vec3<f32>(0.33));
 }}
 return sum/25.0;
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g:vec3<u32>) {
 let p=vec2<i32>(g.xy)*${MOTION_CELL}+${MOTION_CELL / 2};let still=difference(p,vec2<i32>(0));
 var best=still;var found=vec2<i32>(0);
 // Sensor noise and flat walls never beat standing still by enough to count.
 if(still>0.018){
  for(var y=-5;y<=5;y++){for(var x=-5;x<=5;x++){
   let d=vec2<i32>(x,y)*4;let cost=difference(p,d)+0.0009*length(vec2<f32>(d));
   if(cost<best){best=cost;found=d;}
  }}
  let coarse=found;
  for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){
   let d=coarse+vec2<i32>(x,y)*2;let cost=difference(p,d)+0.0009*length(vec2<f32>(d));
   if(cost<best){best=cost;found=d;}
  }}
 }
 let sure=smoothstep(0.25,0.6,1.0-best/max(still,0.0001))*smoothstep(0.018,0.05,still);
 let velocity=vec2<f32>(f32(found.x),-f32(found.y))/${INPUT_SIZE}.0*rate.x;
 motion[(${MOTION_GRID - 1}u-g.y)*${MOTION_GRID}u+g.x]=vec4<f32>(velocity,sure,0);
}`;

function half(bits) {
  const sign = bits & 0x8000 ? -1 : 1, exponent = (bits >> 10) & 31, fraction = bits & 1023;
  return sign * (exponent ? 2 ** (exponent - 15) * (1 + fraction / 1024) : 2 ** -24 * fraction);
}
// Input channels are padded to a group of four; output channels already are.
function stepWeights(step, shapes, data) {
  const inputs = shapes[step.in[0]][2], outputs = shapes[step.out][2], taps = step.kernel ** 2;
  const depth = step.op === 'depthwise' ? outputs : inputs, rows = step.op === 'depthwise' ? 1 : outputs;
  const stride = quads(depth) * 4, count = rows * taps * stride;
  const result = new Float32Array(count + quads(outputs) * 4);
  // Convolution kernels are stored per output channel; group four channels per tap.
  for (let o = 0; o < rows; o++) for (let t = 0; t < taps; t++) for (let i = 0; i < depth; i++) {
    const at = step.op === 'conv'
      ? (((o >> 2) * taps + t) * (stride / 4) + (i >> 2)) * 16 + (o & 3) * 4 + (i & 3)
      : t * stride + i;
    result[at] = half(data[step.weights + (o * taps + t) * depth + i]);
  }
  for (let o = 0; o < outputs; o++) result[count + o] = half(data[step.bias + o]);
  return result;
}

// Multiply-adds per step, to cut the network into slices of similar length.
function work(step, shapes) {
  const [h, w, c] = shapes[step.out], [ih, iw, ic] = shapes[step.in[0]];
  if (step.op === 'conv') return h * w * quads(c) * step.kernel ** 2 * quads(ic) * 4;
  if (step.op === 'depthwise') return h * w * quads(c) * step.kernel ** 2;
  if (step.op === 'pool') return ih * iw * quads(ic);
  if (step.op === 'transpose') return h * w * quads(ic);
  return h * w * quads(c) * (step.op === 'resize' ? 4 : 1);
}

async function createPersonModel(device, bytes) {
  const headerLength = new DataView(bytes).getUint32(0, true);
  const graph = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, headerLength)));
  const data = new Uint16Array(bytes, 4 + headerLength, graph.weightCount);
  const { shapes, steps } = graph;
  const buffers = [];
  const buffer = (label, size, usage) => {
    const created = device.createBuffer({ label, size, usage });
    buffers.push(created);
    return created;
  };
  const { STORAGE, COPY_DST, COPY_SRC, MAP_READ } = GPUBufferUsage;
  const tensors = {};
  const tensor = id => tensors[id] ??= buffer(`Person tensor ${id}`,
    shapes[id][0] * shapes[id][1] * quads(shapes[id][2]) * 16, STORAGE | COPY_DST | COPY_SRC);
  const maskBytes = INPUT_SIZE * INPUT_SIZE;
  const packed = buffer('Person mask', maskBytes, STORAGE | COPY_SRC);
  const readback = buffer('Person mask readback', maskBytes, MAP_READ | COPY_DST);
  const pipelines = new Map();
  const passes = await Promise.all(steps.map(async step => {
    const { code, size, packed: last } = program(step, shapes);
    if (!pipelines.has(code)) pipelines.set(code, device.createComputePipelineAsync({
      label: `Person ${step.op}`, layout: 'auto',
      compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
    }));
    const bindings = [tensor(step.in[0]), last ? packed : tensor(step.out)];
    if (step.in[1] !== undefined) bindings.push(tensor(step.in[1]));
    if (step.weights !== undefined) {
      const values = stepWeights(step, shapes, data);
      const stored = buffer('Person weights', values.byteLength, STORAGE | COPY_DST);
      device.queue.writeBuffer(stored, 0, values);
      bindings.push(stored);
    }
    const pipeline = await pipelines.get(code);
    return { pipeline, size, group: device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: bindings.map((resource, binding) => ({ binding, resource: { buffer: resource } })) }) };
  }));
  const input = tensor(graph.input);
  const previous = buffer('Person previous frame', input.size, STORAGE | COPY_DST);
  const motion = buffer('Person motion', MOTION_GRID ** 2 * 16, STORAGE | COPY_SRC);
  const rate = buffer('Person motion rate', 16, GPUBufferUsage.UNIFORM | COPY_DST);
  const motionPipeline = await device.createComputePipelineAsync({ label: 'Person motion', layout: 'auto',
    compute: { module: device.createShaderModule({ code: MOTION_WGSL }), entryPoint: 'main' } });
  const motionGroup = device.createBindGroup({ layout: motionPipeline.getBindGroupLayout(0),
    entries: [input, previous, motion, rate].map((resource, binding) => ({ binding, resource: { buffer: resource } })) });
  const pixels = new Float32Array(maskBytes * 4);
  // Each step also carries the cost of starting it.
  const costs = steps.map(step => work(step, shapes) + 40000), total = costs.reduce((sum, cost) => sum + cost, 0);
  return {
    // Returns one byte of confidence per pixel of a 256 × 256 RGBA frame. One call at a time.
    motion,
    // elapsedS is the time since the previous frame, or 0 when there is none to compare.
    // Slices are submitted one per turn(), so a slow GPU can draw between them.
    async segment(rgba, elapsedS = 0, slices = 1, turn = null) {
      let values = rgba;
      if (!(rgba instanceof Float32Array)) {
        values = pixels;
        for (let i = 0; i < pixels.length; i++) pixels[i] = (i & 3) === 3 ? 0 : rgba[i] / 255;
      }
      device.queue.writeBuffer(input, 0, values);
      device.queue.writeBuffer(rate, 0, new Float32Array([elapsedS > 0 ? 1 / elapsedS : 0, 0, 0, 0]));
      let encoder, pass, done = 0, slice = 1;
      const begin = () => {
        encoder = device.createCommandEncoder({ label: 'Fawn person mask' });
        pass = encoder.beginComputePass({ label: 'Fawn person mask' });
      };
      begin();
      for (const [index, { pipeline, group, size }] of passes.entries()) {
        if (turn && slice < slices && done >= total * slice / slices) {
          pass.end();
          device.queue.submit([encoder.finish()]);
          slice++;
          await turn();
          begin();
        }
        done += costs[index];
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(...size);
      }
      pass.setPipeline(motionPipeline);
      pass.setBindGroup(0, motionGroup);
      pass.dispatchWorkgroups(MOTION_GRID / 8, MOTION_GRID / 8);
      pass.end();
      encoder.copyBufferToBuffer(input, 0, previous, 0, input.size);
      encoder.copyBufferToBuffer(packed, 0, readback, 0, maskBytes);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const mask = new Uint8Array(readback.getMappedRange()).slice();
      readback.unmap();
      return mask;
    },
    destroy() { buffers.forEach(created => created.destroy()); },
  };
}

export { INPUT_SIZE, createPersonModel };
