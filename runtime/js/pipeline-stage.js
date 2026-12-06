// Convert the WebIDL record<USVString, double> before device validation.
export function convertPipelineStage(stage) {
  const constants = stage?.constants;
  if (constants === undefined) return stage;
  if (constants === null || (typeof constants !== 'object' && typeof constants !== 'function'))
    throw new TypeError('pipeline constants must be a record');
  const converted = Object.create(null);
  for (const key of Reflect.ownKeys(constants)) {
    if (!Object.prototype.propertyIsEnumerable.call(constants, key)) continue;
    if (typeof key === 'symbol') throw new TypeError('pipeline constant key must be a string');
    const number = +constants[key];
    if (!Number.isFinite(number)) throw new TypeError('pipeline constant must be a finite double');
    converted[key.toWellFormed()] = number;
  }
  return { module: stage.module, entryPoint: stage.entryPoint, constants: converted };
}
