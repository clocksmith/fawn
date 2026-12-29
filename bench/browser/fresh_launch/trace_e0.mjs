// E0 Chrome trace summary extractor for bench/browser/fresh_launch.
// Attributes surface sizes strictly to verified Viz render-pass backing events;
// ignores unrelated width/height fields from DOM/layout/image events.

export const E0_TRACE_CATEGORIES =
  "gpu,cc,viz,benchmark,blink,blink_style,devtools.timeline,disabled-by-default-gpu.service,disabled-by-default-viz.quads";

export const VERIFIED_SURFACE_SIZE_EVENTS = Object.freeze([
  "renderer.skia.render_pass_backings",
  "SkiaRenderer::AllocateRenderPassResourceIfNeeded",
  "RenderPassBacking",
]);

const VERIFIED_SURFACE_SIZE_EVENT_SET = new Set(VERIFIED_SURFACE_SIZE_EVENTS);

function pct(values, q) {
  if (!values || !values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(s.length * q) - 1)];
}

function summarizeDurations(dursMs) {
  if (!dursMs.length) return { count: 0, totalMs: 0, p50Ms: null, p95Ms: null };
  const totalMs = dursMs.reduce((a, b) => a + b, 0);
  return { count: dursMs.length, totalMs, p50Ms: pct(dursMs, 0.5), p95Ms: pct(dursMs, 0.95) };
}

function parseWxH(text) {
  if (typeof text !== "string") return null;
  const match = text.match(/\b(\d+)x(\d+)\b/);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

function extractVerifiedSurfaceSize(name, args) {
  if (!args || typeof args !== "object") return null;
  const sourceEvent = VERIFIED_SURFACE_SIZE_EVENT_SET.has(name)
    ? name
    : (typeof args.anno === "string" && VERIFIED_SURFACE_SIZE_EVENT_SET.has(args.anno))
      ? args.anno
      : null;
  if (!sourceEvent) return null;

  if (typeof args.width === "number" && typeof args.height === "number" && args.width > 0 && args.height > 0) {
    return { sourceEvent, width: args.width, height: args.height };
  }
  const fromSize = parseWxH(args.size);
  if (fromSize) return { sourceEvent, ...fromSize };
  if (typeof args.value === "string") {
    const m = args.value.match(/"size"\s*:\s*"(\d+)x(\d+)"/);
    if (m) {
      const width = Number(m[1]);
      const height = Number(m[2]);
      if (width > 0 && height > 0) return { sourceEvent, width, height };
    }
  }
  return null;
}

export function summarizeTraceE0(traceEvents) {
  const events = traceEvents ?? [];
  const openStacks = new Map();
  const durBuckets = {
    UpdateLayoutTree: [],
    "Document::updateStyle": [],
    Layout: [],
    "DirectRenderer::DrawFrame": [],
    "SkiaRenderer::FinishDrawingFrame": [],
    "SkiaRenderer::SwapBuffers": [],
    "SkiaOutputSurfaceImplOnGpu::FinishPaintCurrentFrame": [],
    "SkiaOutputSurfaceImplOnGpu::FinishPaintRenderPass": [],
    "SkiaOutputSurfaceImplOnGpu::SwapBuffers": [],
  };
  const renderSurfaceTotals = [];
  const renderSurfaceListSizes = [];
  const renderSurfaceByReason = {};
  let bypassRpdqCount = 0;
  let drawRenderPassCount = 0;
  let drawRenderPassQuadsSum = 0;
  const quadMaterialCounts = {};
  const elementCounts = [];
  const dirtyObjects = [];
  const totalObjects = [];
  let partialLayoutCount = 0;
  const surfaceSizes = new Map();

  const recordDuration = (name, durUs) => {
    if (Object.hasOwn(durBuckets, name) && Number.isFinite(durUs) && durUs >= 0) {
      durBuckets[name].push(durUs / 1000);
    }
  };

  const recordSurfaceSize = (name, args) => {
    const parsed = extractVerifiedSurfaceSize(name, args);
    if (!parsed) return;
    const key = `${parsed.sourceEvent}:${parsed.width}x${parsed.height}`;
    const existing = surfaceSizes.get(key);
    surfaceSizes.set(key, {
      sourceEvent: parsed.sourceEvent,
      width: parsed.width,
      height: parsed.height,
      area: parsed.width * parsed.height,
      count: (existing?.count ?? 0) + 1,
    });
  };

  const recordArgs = (name, args) => {
    if (!args || typeof args !== "object") return;
    if (name === "UpdateLayoutTree" && typeof args.elementCount === "number") {
      elementCounts.push(args.elementCount);
    }
    if (name === "Layout" && args.beginData && typeof args.beginData === "object") {
      if (typeof args.beginData.dirtyObjects === "number") dirtyObjects.push(args.beginData.dirtyObjects);
      if (typeof args.beginData.totalObjects === "number") totalObjects.push(args.beginData.totalObjects);
      if (args.beginData.partialLayout === true) partialLayoutCount += 1;
    }
    if (name === "LayerTreeHostImpl::CalculateRenderPasses" && typeof args["render_surface_list.size()"] === "number") {
      renderSurfaceListSizes.push(args["render_surface_list.size()"]);
    }
    if (name === "DirectRenderer::DrawRenderPass") {
      drawRenderPassCount += 1;
      if (typeof args.NumberOfQuads === "number") drawRenderPassQuadsSum += args.NumberOfQuads;
    }
    if (name === "SkiaRenderer::DoDrawQuad" && typeof args.material === "string") {
      quadMaterialCounts[args.material] = (quadMaterialCounts[args.material] ?? 0) + 1;
    }
    recordSurfaceSize(name, args);
  };

  for (const ev of events) {
    const name = ev.name ?? "";
    const ph = ev.ph;
    if (ph === "i" || ph === "I") {
      if (name === "RenderSurfaceReasonCount" && ev.args && typeof ev.args === "object") {
        for (const [k, v] of Object.entries(ev.args)) {
          if (typeof v !== "number") continue;
          if (k === "total") {
            renderSurfaceTotals.push(v);
          } else {
            const slot = renderSurfaceByReason[k] ?? (renderSurfaceByReason[k] = { samples: 0, sum: 0, max: 0 });
            slot.samples += 1;
            slot.sum += v;
            if (v > slot.max) slot.max = v;
          }
        }
      } else if (name === "Bypass RPDQ") {
        bypassRpdqCount += 1;
      } else {
        recordSurfaceSize(name, ev.args);
      }
      continue;
    }
    if (ph === "X") {
      recordDuration(name, ev.dur);
      recordArgs(name, ev.args);
    } else if (ph === "B") {
      const stackKey = `${ev.pid ?? 0}:${ev.tid ?? 0}`;
      let stack = openStacks.get(stackKey);
      if (!stack) { stack = []; openStacks.set(stackKey, stack); }
      stack.push(ev);
    } else if (ph === "E") {
      // End events can omit the name. A thread closes its innermost open event.
      const begin = openStacks.get(`${ev.pid ?? 0}:${ev.tid ?? 0}`)?.pop();
      if (!begin || (name && name !== begin.name)) continue;
      recordArgs(begin.name, { ...begin.args, ...ev.args });
      if (Number.isFinite(ev.ts) && Number.isFinite(begin.ts)) recordDuration(begin.name, ev.ts - begin.ts);
    }
  }

  const drawFrameCount = durBuckets["DirectRenderer::DrawFrame"].length;
  const nonRootPasses = Math.max(0, drawRenderPassCount - drawFrameCount);
  const nonRootTotal = nonRootPasses + bypassRpdqCount;
  const sizeRows = [...surfaceSizes.values()].sort((a, b) => b.area - a.area);
  return {
    renderSurfaceReasonCounts: {
      totalSamples: renderSurfaceTotals.length,
      totalP50: pct(renderSurfaceTotals, 0.5),
      totalMax: renderSurfaceTotals.length ? Math.max(...renderSurfaceTotals) : null,
      listSizeSamples: renderSurfaceListSizes.length,
      listSizeP50: pct(renderSurfaceListSizes, 0.5),
      listSizeMax: renderSurfaceListSizes.length ? Math.max(...renderSurfaceListSizes) : null,
      byReason: renderSurfaceByReason,
    },
    canPassBeDrawnDirectly: {
      bypassedCount: bypassRpdqCount,
      drawRenderPassCount,
      drawFrameCount,
      nonRootDrawRenderPassEstimate: nonRootPasses,
      bypassRateEstimate: nonRootTotal > 0 ? bypassRpdqCount / nonRootTotal : null,
      drawRenderPassQuadsSum,
      quadMaterialCounts,
    },
    surfaceSizes: {
      verifiedProducerEvents: VERIFIED_SURFACE_SIZE_EVENTS,
      uniqueCount: sizeRows.length,
      maxAreaPx: sizeRows.length ? sizeRows[0].area : null,
      top: sizeRows.slice(0, 12),
    },
    blinkStyleLayout: {
      updateLayoutTree: {
        ...summarizeDurations(durBuckets.UpdateLayoutTree),
        elementCountSum: elementCounts.reduce((a, b) => a + b, 0),
        elementCountMax: elementCounts.length ? Math.max(...elementCounts) : null,
      },
      updateStyle: summarizeDurations(durBuckets["Document::updateStyle"]),
      layout: {
        ...summarizeDurations(durBuckets.Layout),
        dirtyObjectsSum: dirtyObjects.reduce((a, b) => a + b, 0),
        dirtyObjectsP50: pct(dirtyObjects, 0.5),
        dirtyObjectsMax: dirtyObjects.length ? Math.max(...dirtyObjects) : null,
        totalObjectsMax: totalObjects.length ? Math.max(...totalObjects) : null,
        partialLayoutCount,
      },
    },
    gpuVizTiming: {
      drawFrame: summarizeDurations(durBuckets["DirectRenderer::DrawFrame"]),
      finishDrawingFrame: summarizeDurations(durBuckets["SkiaRenderer::FinishDrawingFrame"]),
      swapBuffers: summarizeDurations(durBuckets["SkiaRenderer::SwapBuffers"]),
      gpuFinishPaintCurrentFrame: summarizeDurations(durBuckets["SkiaOutputSurfaceImplOnGpu::FinishPaintCurrentFrame"]),
      gpuFinishPaintRenderPass: summarizeDurations(durBuckets["SkiaOutputSurfaceImplOnGpu::FinishPaintRenderPass"]),
      gpuSwapBuffers: summarizeDurations(durBuckets["SkiaOutputSurfaceImplOnGpu::SwapBuffers"]),
    },
  };
}
