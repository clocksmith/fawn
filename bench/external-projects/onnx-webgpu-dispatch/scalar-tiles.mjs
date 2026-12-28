// A single-variable diagnostic on the pinned ORT float32 MatMuls. Restrict the
// rewrite to the exact shaders we inspected, including their index expressions.
const kernels = new Map([
  ['111af32f9f8349e3487d5594d82ee7869fe23f9d30b8fc55127c31477370d772', 'MatMul'],
  ['90b84157b3e164cdb2bd06c44623b415965c8df933748ab7a50b3b70e2736e1e', 'MatMul'],
  ['ed2051509b30ac1f5aab9d64a9f074a3ac1236e4f0ae8c1b26da4f2027f0bee1', 'MatMulSubgroup'],
]);

function tile(name, width) {
  return `var<workgroup> ${name}: array<f32, ${32 * width * 4}>;
fn probe_load_${name}(r: i32, c: i32) -> vec4<f32> {
  let i = (r * ${width} + c) * 4;
  return vec4<f32>(${name}[i], ${name}[i+1], ${name}[i+2], ${name}[i+3]);
}
fn probe_store_${name}(r: i32, c: i32, v: vec4<f32>) {
  let i = (r * ${width} + c) * 4;
  ${name}[i] = v.x;
  ${name}[i+1] = v.y;
  ${name}[i+2] = v.z;
  ${name}[i+3] = v.w;
}`;
}

export function scalarTiles({ code, label }, hash) {
  if (!['MatMul', 'MatMulSubgroup'].includes(label)) return code;
  if (kernels.get(hash) !== label) throw new Error(`unrecognized ${label} WGSL ${hash}`);
  const subgroup = label === 'MatMulSubgroup';
  const access = /(mm_[AB]sub)(?:\[0\])?\[([^\]]+)\]\[([^\]]+)\](?: = (mm_read[AB]\([^;]+\));)?/g;
  let loads = 0, stores = 0, declarations = 0;
  const changed = code.replace(access, (_, name, row, col, value) => {
    if (value) {
      stores++;
      return `probe_store_${name}(${row}, ${col}, ${value});`;
    }
    loads++;
    return `probe_load_${name}(${row}, ${col})`;
  }).replace(/var<workgroup> (mm_[AB]sub): [^;]+;/g, (_, name) => {
    declarations++;
    return tile(name, subgroup ? 32 : 8);
  });
  if (loads !== (subgroup ? 96 : 5) || stores !== (subgroup ? 1 : 2) || declarations !== stores)
    throw new Error(`incomplete tile rewrite for ${label}`);
  return changed;
}
