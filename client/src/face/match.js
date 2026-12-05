// @ts-check
/** @typedef {number[]} Descriptor  an SFace feature: 128 numbers of unit length */
/** @typedef {{ id: string, descriptors?: Descriptor[], mean?: Descriptor | null }} EnrolledMember */
/** @typedef {{ id: string, distance: number }} Ranked */
/** @typedef {{ id: string | null, distance: number, margin: number, reason: 'none' | 'far' | 'close-call' | 'ok' }} MatchResult */
/** @typedef {{ threshold?: number, margin?: number }} MatchOptions */
/* ===== face matching: pure functions, no DOM and no library =====
   A descriptor is the SFace feature: 128 numbers scaled to unit length. The metric is euclidean on unit vectors, so
   d = sqrt(2 - 2 * cos) for the cosine similarity cos (cos 1 -> d 0, cos 0.5 -> d 1, cos 0 -> d 1.41). OpenCV's own SFace
   cosine threshold is 0.363, which is d = 1.13. A member has 1 to 8 enrolment shots plus learned ones (see POST /members/:id/face/learn).
   The reception screen compares a live descriptor with every enrolled member and accepts a match only when it is
   both close (THRESHOLD) and clearly better than the runner-up (MARGIN), and only after it won 2 of the last 3 frames. */
export const THRESHOLD = 1.10;    /* distance below which a face counts as the same person: cos 0.395, a little stricter than OpenCV's 0.363 (d 1.13); MARGIN guards against look-alikes */
export const MARGIN = 0.10;       /* the second-best member must be at least this much further away than the best */
export const STABLE_NEED = 2;     /* the same member must win this many of the last STABLE_WINDOW frames ... */
export const STABLE_WINDOW = 3;   /* ... counted over this many frames that had a face */

/**
 * @param {Descriptor} a
 * @param {Descriptor} b
 * @returns {number}
 */
export function distance(a, b) {
  var n = Math.min(a.length, b.length), s = 0;
  for (var i = 0; i < n; i++) { var d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}

export const CONSISTENT = 0.70;   /* consecutive frames closer than this to the newest one (cos 0.755) are the same face and are averaged; another person is at cos 0.4 or less */

/* element-wise mean of several descriptors (null for an empty list) */
/**
 * @param {Descriptor[] | null | undefined} list
 * @returns {Descriptor | null}
 */
export function mean(list) {
  if (!list || !list.length) return null;
  var n = list[0].length, out = new Array(n).fill(0);
  list.forEach(function (d) { for (var i = 0; i < n; i++) out[i] += d[i]; });
  for (var i = 0; i < n; i++) out[i] /= list.length;
  return out;
}
/* scale to unit length, like every stored descriptor (a zero vector is returned as it is) */
/**
 * @param {Descriptor} d
 * @returns {Descriptor}
 */
export function normalise(d) {
  var s = 0; for (var i = 0; i < d.length; i++) s += d[i] * d[i];
  s = Math.sqrt(s);
  return s > 0 ? d.map(function (x) { return x / s; }) : d.slice();
}
/* the mean of the frames that agree with the newest one (the newest is last), re-normalised.
   Frames further than `limit` from the newest are left out, so a changed face never gets mixed in. */
/**
 * @param {Descriptor[] | null | undefined} frames
 * @param {number} [limit]
 * @returns {Descriptor | null}
 */
export function smooth(frames, limit) {
  if (!frames || !frames.length) return null;
  var last = frames[frames.length - 1], lim = limit != null ? limit : CONSISTENT;
  var ok = frames.filter(function (f) { return f === last || distance(f, last) < lim; });
  return ok.length === 1 ? last : normalise(mean(ok));
}

/* adds the cached average of the shots to each member ({ id, descriptors, mean }); call once when the list loads */
/**
 * @param {EnrolledMember[] | null | undefined} members
 * @returns {EnrolledMember[]}
 */
export function prepareMembers(members) {
  return (members || []).map(function (m) {
    var ds = m.descriptors || [];
    return Object.assign({}, m, { mean: ds.length > 1 ? normalise(mean(ds)) : null });
  });
}

/* members: [{ id, descriptors: [[128]...], mean? }]. Returns [{ id, distance }] sorted by distance; a member's distance is
   the smallest over their shots and their mean (see prepareMembers). Members without usable descriptors are skipped. */
/**
 * @param {Descriptor} descriptor
 * @param {EnrolledMember[] | null | undefined} members
 * @returns {Ranked[]}
 */
export function rank(descriptor, members) {
  var out = [];
  (members || []).forEach(function (m) {
    var best = Infinity;
    (m.descriptors || []).forEach(function (d) { var x = distance(descriptor, d); if (x < best) best = x; });
    if (m.mean) { var xm = distance(descriptor, m.mean); if (xm < best) best = xm; }
    if (best !== Infinity) out.push({ id: m.id, distance: best });
  });
  return out.sort(function (a, b) { return a.distance - b.distance; });
}

/* { id, distance, margin, reason }: id is null unless the face is accepted; reason is 'none' | 'far' | 'close-call' | 'ok' */
/**
 * @param {Descriptor} descriptor
 * @param {EnrolledMember[] | null | undefined} members
 * @param {MatchOptions} [opts]
 * @returns {MatchResult}
 */
export function matchFace(descriptor, members, opts) {
  var t = opts && opts.threshold != null ? opts.threshold : THRESHOLD;
  var mg = opts && opts.margin != null ? opts.margin : MARGIN;
  var r = rank(descriptor, members);
  if (!r.length) return { id: null, distance: Infinity, margin: Infinity, reason: 'none' };
  var best = r[0], margin = r.length > 1 ? r[1].distance - best.distance : Infinity;
  if (!(best.distance < t)) return { id: null, distance: best.distance, margin: margin, reason: 'far' };
  if (margin < mg) return { id: null, distance: best.distance, margin: margin, reason: 'close-call' };
  return { id: best.id, distance: best.distance, margin: margin, reason: 'ok' };
}

/* push the winner of a frame that HAD a face (an id, or null for "nobody accepted"); returns the id once it has won
   `need` of the last `win` frames, then starts over, so one standing person is reported once, not on every frame.
   A different winner breaks the streak. Frames without any face are simply not pushed: they neither count nor break it. */
/**
 * @param {number} [need]
 * @param {number} [win]
 * @returns {{ push: (id: string | null) => string | null, reset: () => void }}
 */
export function createStabilizer(need, win) {
  var n = need || STABLE_NEED, w = win || STABLE_WINDOW, hist = [];
  return {
    push: function (id) {
      if (id == null) { hist.push(null); if (hist.length > w) hist.shift(); return null; }
      if (hist.some(function (x) { return x != null && x !== id; })) hist = [];
      hist.push(id); if (hist.length > w) hist.shift();
      var c = hist.filter(function (x) { return x === id; }).length;
      if (c >= n) { hist = []; return id; }
      return null;
    },
    reset: function () { hist = []; }
  };
}
