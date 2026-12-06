// Concrete scalar and vector representations shared by the WGSL frontend and target emitters.
export const textTypes = { u32: 'uint', i32: 'int', f32: 'float', bool: 'bool' };
export const vectorTypes = new Map();

export function vectorType(width, element) {
  return element.startsWith('abstract-') ? `vec${width}<${element}>` : element === 'bool' ? `vec${width}<bool>` : `vec${width}${element[0]}`;
}

for (const width of [2, 3, 4]) {
  for (const element of ['u32', 'i32', 'f32', 'bool', 'abstract-int', 'abstract-float']) {
    const type = vectorType(width, element);
    vectorTypes.set(type, { width, element });
    if (textTypes[element]) textTypes[type] = textTypes[element] + width;
  }
}
