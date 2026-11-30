/**
 * The name closest to `name` among `candidates`, if one is close enough to be a typing error: ignoring case, at most one
 * edit for short names, two up to eight letters, three beyond (a swap of neighbours counts as one).
 */
export function similarName(name: string, candidates: Iterable<string>): string | undefined {
    const limit = name.length <= 4 ? 1 : name.length <= 8 ? 2 : 3;
    let best: string | undefined, bestDistance = limit + 1;
    for (const candidate of [...new Set(candidates)].sort()) {
        if (candidate === name || Math.abs(candidate.length - name.length) > limit) continue;
        const d = distance(name.toLowerCase(), candidate.toLowerCase());
        if (d < bestDistance) [best, bestDistance] = [candidate, d];
    }
    return best;
}

/** Edit distance with swaps of neighbouring letters (optimal string alignment). */
function distance(a: string, b: string): number {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        }
    }
    return d[a.length][b.length];
}
