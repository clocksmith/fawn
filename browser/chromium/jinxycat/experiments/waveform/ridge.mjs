export function solve(rows, penalty, first = 0) {
  const inputs = rows.length, cols = rows[0].length;
  for (let i = first; i < inputs; i++) rows[i][i] += penalty;
  for (let i = 0; i < inputs; i++) {
    const pivot = rows[i][i];
    if (!(pivot > 0)) throw Error('Singular training data');
    for (let j = i; j < cols; j++) rows[i][j] /= pivot;
    for (let k = 0; k < inputs; k++) {
      if (i === k) continue;
      const scale = rows[k][i];
      for (let j = i; j < cols; j++) rows[k][j] -= scale * rows[i][j];
    }
  }
}
