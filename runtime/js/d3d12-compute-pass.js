// Compute pipelines and compute pass encoding.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { STATE } from './d3d12-states.js';
import { RootTables } from './d3d12-tables.js';
import { BoundState } from './native-bound-state.js';

const DISPATCH_WORDS = 3;

const computeStages = ({ compute }) => [{ stage: compute }];

/** `code` is what the driver's shaders give for computeStages(). */
function createComputePipeline({ native, device, shaders }, { layout }, [{ handle: code, readsCount }]) {
  // The cached objects come first: a failure after the pipeline exists would leak it.
  const command = shaders.command('dispatch', ...(readsCount ? [layout, layout.constants.workgroups, DISPATCH_WORDS] : []));
  const handle = native.compute_pipeline(device, layout.root, code);
  if (!handle) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
  return { handle, layout, readsCount, command };
}

class D3D12ComputeEncoder {
  constructor(driver) {
    this.driver = driver;
    this.stream = driver.queue.stream;
    this.state = new BoundState();
    this.tables = new RootTables(this.stream, driver.list, false);
    this.pipeline = null;
    this.writes = null;
  }

  begin(writes) {
    this.state.clear();
    this.pipeline = null;
    this.writes = writes;
    if (writes) this.driver.queries.timestamp(writes.querySet, writes.beginningOfPassWriteIndex);
  }

  end() {
    const { writes } = this;
    if (writes) this.driver.queries.timestamp(writes.querySet, writes.endOfPassWriteIndex);
  }

  reset() { this.writes = null; }

  /** Zeros record commands of their own, so they come before the dispatch names anything. */
  fill() {
    const { driver, pipeline: { layout }, state: { groups } } = this;
    for (let i = 0; i < layout.groupCount; i++) if (groups[i]) driver.fillGroup(groups[i]);
  }

  /** Every dispatch may read what the one before it wrote, so each names its resources again. */
  use() {
    const { driver, pipeline: { layout }, state: { groups } } = this;
    for (let i = 0; i < layout.groupCount; i++) if (groups[i]) driver.useGroup(groups[i]);
  }

  bind() {
    const { driver: { list, states }, pipeline, stream } = this;
    states.flush();
    list.refresh();
    list.bindPipeline(stream, pipeline.handle);
    this.tables.apply(pipeline.layout, this.state);
  }

  dispatch(x, y, z) {
    const { pipeline } = this;
    this.fill();
    this.use();
    this.bind();
    if (pipeline.readsCount) this.tables.setHidden(pipeline.layout.constants.workgroups, x, y, z);
    this.stream.dispatch(x, y, z);
  }

  dispatchIndirect(buffer, offset) {
    const { driver, pipeline } = this;
    driver.touch(buffer, false);
    this.fill();
    let place = { handle: buffer.handle, offset };
    if (pipeline.readsCount) place = driver.indirect.compose(buffer, offset, 0, DISPATCH_WORDS, DISPATCH_WORDS);
    else driver.states.useBuffer(buffer, STATE.INDIRECT);
    this.use();
    this.bind();
    this.stream.indirect(pipeline.command, place.handle, place.offset);
    if (pipeline.readsCount) this.tables.forgetHidden();
  }
}

export { D3D12ComputeEncoder, computeStages, createComputePipeline };
