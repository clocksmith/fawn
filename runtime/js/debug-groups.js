// Markers are advisory. Unbalanced debug groups invalidate the enclosing recording.
export function createDebugGroups(record) {
  let depth = 0;
  return {
    methods: {
      pushDebugGroup(label) { String(label); record(() => { depth++; }); },
      popDebugGroup() {
        record(() => {
          if (!depth) throw new Error('Cannot pop an empty debug group stack');
          depth--;
        });
      },
      insertDebugMarker(label) { String(label); record(() => {}); },
    },
    finish() {
      if (depth) throw new Error('Unclosed debug groups at end of recording');
    },
  };
}
