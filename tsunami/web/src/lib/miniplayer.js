// One video player for the whole app. The watch page reserves a spot for it (a "slot"); when you leave the page,
// the same player — still playing, same <video> element — shrinks into a mini player in the corner (like YouTube).
import { useSyncExternalStore } from 'react';

let state = {
  video: null,     // the video being played: { id, hls, thumb, subtitles, title, channel, duration, ... }
  startAt: 0,      // where playback started (only used when the video first loads)
  resumed: false,  // startAt is where the viewer stopped last time ("Start over" shows)
  slot: null,      // the watch page's placeholder element while that page shows this video
  handlers: {},    // from the watch page: onNext, onPrev, onProgress, theater, onTheater, onChapters, nextVideo, suggestions, autoplay, onAutoplay
  next: null,      // what to play after this one when the mini player is on its own: { id, list }
  autoplay: true,
};
const subs = new Set();
const set = (patch) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
export const getPlayer = () => state;
export const usePlayer = (sel = (s) => s) => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => sel(state));

let videoEl = null;
export const registerVideo = (el) => { videoEl = el; };
export const videoElement = () => videoEl;

/** The watch page asks to play a video. The same video keeps playing where it is (coming back from the mini player). */
export function play(video, { startAt = 0, resumed = false } = {}) {
  if (state.video?.id === video.id) { set({ video: { ...state.video, ...video } }); return; }
  set({ video, startAt, resumed });
}
let leaving = null;
/** The watch page shows its placeholder; the player sits on top of it. */
export const attach = (slot, handlers, extra = {}) => { leaving = null; set({ slot, handlers, ...extra }); };
export const updateHandlers = (handlers, extra = {}) => set({ handlers, ...extra });
/** The watch page went away (or shows something else): keep playing in the mini player. */
export function detach(slot) {
  if (state.slot !== slot) return;
  // Wait a moment: the page may just be moving its placeholder (theater mode) and attach again right away.
  leaving = slot;
  queueMicrotask(() => {
    if (leaving !== slot || state.slot !== slot) return;
    leaving = null;
    // Nothing worth keeping on screen if it hasn't started or has finished.
    if (!videoEl || (videoEl.paused && (videoEl.currentTime < 1 || videoEl.ended))) close();
    else set({ slot: null, handlers: {} });
  });
}
export const setNext = (next) => set({ next });
export function close() { videoEl?.pause(); set({ video: null, slot: null, handlers: {}, next: null, startAt: 0, resumed: false }); }
export function seek(seconds) { if (videoEl) { videoEl.currentTime = seconds; videoEl.play().catch(() => {}); } }
export const currentTime = () => videoEl?.currentTime || 0;
