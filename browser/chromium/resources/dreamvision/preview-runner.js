// Dreamvision's isolated preview and publish workflow.
const createDreamvisionRunner = ({ device, trial, score, state }) => {
  const GRAVITIES = [-25, 25];
  const SPLATS_PER_STEP = 32;
  const splats = [];
  let original;
  let candidate;
  let frame;
  let review;
  let paintTask;
  let operation;
  let closed = false;
  let closing;

  async function releaseReview() {
    const discarded = review;
    review = undefined;
    if (discarded) await state.release(discarded.checkpoint);
  }

  function run(task) {
    if (closed) throw new Error('Dreamvision has closed.');
    if (operation) throw new Error('A Dreamvision operation is already in progress.');
    const controller = new AbortController();
    const promise = Promise.resolve().then(() => task(controller.signal)).finally(() => {
      operation = undefined;
    });
    operation = { controller, promise };
    return promise;
  }

  async function cancel() {
    const pending = operation;
    if (pending) {
      pending.controller.abort();
      await pending.promise.catch(() => {});
    }
    await releaseReview();
  }

  function present(next) {
    frame = next;
    return next;
  }

  function matchesSamples(actual, expected) {
    return actual.length === expected.length && actual.every(({ data }, index) => {
      const comparison = expected[index].data;
      return data.length === comparison.length && data.every((value, i) => value === comparison[i]);
    });
  }

  async function validatedApply(action) {
    const filters = ['internal', 'out-of-memory', 'validation'];
    for (const filter of filters) device.pushErrorScope(filter);
    let result;
    try {
      result = await action();
    } finally {
      const errors = await Promise.all(filters.map(() => device.popErrorScope()));
      const failure = errors.find(error => error !== null);
      if (failure) throw new Error(failure.message);
    }
    return result;
  }

  function resultSummary(result) {
    return {
      gravity: result.gravity,
      best: result.best,
      passed: result.passed,
      finalShare: result.finalShare,
      image: result.samples.at(-1),
    };
  }

  return {
    reset() {
      return run(async signal => {
        await paintTask;
        signal.throwIfAborted();
        await releaseReview();
        const next = trial.surface(device);
        try {
          trial.seed(next);
          const image = await next.read();
          signal.throwIfAborted();
          original?.destroy();
          original = next;
          return present(image);
        } catch (error) {
          next.destroy();
          throw error;
        }
      });
    },

    paint(splat, onFrame) {
      if (closed || operation || review) return;
      splats.push(splat);
      paintTask ??= (async () => {
        while (splats.length && !closed) {
          original.step(splats.splice(0, SPLATS_PER_STEP));
          const image = await original.read();
          if (!closed) onFrame(present(image));
        }
      })().finally(() => { paintTask = undefined; });
      return paintTask;
    },

    compare(gravities = GRAVITIES) {
      if (!Array.isArray(gravities) || gravities.length !== 2
        || gravities.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < -60 || value > 60)) {
        return Promise.reject(new Error('Preview settings must be two finite gravity numbers between -60 and 60.'));
      }
      const selected = [gravities[0], gravities[1]];
      return run(async signal => {
        await paintTask;
        signal.throwIfAborted();
        await releaseReview();
        candidate ??= trial.surface(device);
        const initial = score.measure(frame).total;
        const checkpoint = await state.save(original);
        const results = [];
        try {
          for (const gravity of selected) {
            signal.throwIfAborted();
            await state.restore(checkpoint, candidate);
            signal.throwIfAborted();
            results.push(await score.run(candidate, gravity, initial, signal));
          }
          signal.throwIfAborted();
          review = { checkpoint, initial, results };
          return results.map(resultSummary);
        } catch (error) {
          await state.release(checkpoint);
          throw error;
        }
      });
    },

    apply(index) {
      return run(async signal => {
        const result = review?.results[index];
        if (!result) throw new Error('This Dreamvision preview cannot be applied.');
        const next = await validatedApply(async () => {
          await state.restore(review.checkpoint, candidate);
          signal.throwIfAborted();
          return score.run(candidate, result.gravity, review.initial, signal);
        });
        signal.throwIfAborted();
        if (!matchesSamples(next.samples, result.samples)) {
          throw new Error('Apply differed from the preview. Your original drawing is unchanged.');
        }
        // Publish the verified surface. Until this swap, every submission targets
        // the candidate and the original still owns the last accepted drawing.
        await releaseReview();
        signal.throwIfAborted();
        [original, candidate] = [candidate, original];
        return present(next.samples.at(-1));
      });
    },

    cancel,

    close() {
      if (!closing) {
        closed = true;
        closing = (async () => {
          splats.length = 0;
          try {
            await cancel();
          } finally {
            await paintTask?.catch(() => {});
            original?.destroy();
            candidate?.destroy();
          }
        })();
      }
      return closing;
    },
  };
};
