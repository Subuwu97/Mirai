import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import Icon from './Icons.jsx';
import { duration as fmt } from '../lib/format.js';
import { getPref, setPref } from '../lib/prefs.js';
import { chapterAt } from '../../../../shared/chapters.js';
import { StoryboardFrame, Countdown, EndScreen, ContextMenu, StatsPanel, ShortcutsDialog, CC_DEFAULT, CC_OPTIONS, CC_SIZES, cueVars, ccOptionLabel } from './PlayerParts.jsx';

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const SLEEP = [10, 15, 20, 30, 45, 60];
const COUNTDOWN = 8;
const qualityLabel = (h) => `${h}p${h >= 2160 ? ' 4K' : h >= 1440 ? ' HD' : h >= 720 ? ' HD' : ''}`;
const speedName = (s) => (s === 1 ? 'Normal' : `${Number(s.toFixed(2))}`);
// The sleep timer outlives one video: autoplay starts the next one in a new player.
const sleep = { at: 0, end: false };
// Keys are left alone while someone types: inputs, text areas, selects and anything editable.
const typing = (el) => !!el && el !== document.body && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest?.('[contenteditable=""],[contenteditable="true"],[role=textbox]'));
const ambientAllowed = () => !(typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);

/**
 * HLS video player with YouTube's controls and shortcuts (press ? for the list).
 * subtitles: [{ id, lang, label, url, default }] (WebVTT), drawn by the player so viewers can style them; the default
 *   track shows until the viewer picks captions themselves.
 * enhanced: [{ height, label, url }] "Enhanced bitrate" playlists. They aren't in the master playlist, so Auto (hls.js ABR)
 *   never picks them; choosing one in the quality menu switches to that playlist at the same spot.
 * chapters: [{ start, title }] split the seek bar; storyboard: sprite sheets for hover previews (see PlayerParts).
 * nextVideo / suggestions / autoplayNext: the "Up next" countdown and the end screen (onNext plays the next one, onPick another).
 * resumed: startAt is where the viewer stopped last time (shows "Start over").
 * mini: compact controls for the corner mini player (onExpand / onClose). onVideo receives the <video> element.
 */
export default function Player({ src, poster, subtitles = [], enhanced = [], autoPlay = true, startAt = 0, resumed = false, live = false,
  videoId, chapters = null, storyboard = null, nextVideo, suggestions = [], autoplayNext = false, onAutoplayNext, onPick, onPrev,
  onProgress, onEnded, onPlay, onNext, theater, onTheater, onChapters, mini = false, onExpand, onClose, onVideo, className = '' }) {
  const wrap = useRef(null);
  const video = useRef(null);
  const bar = useRef(null);
  const cueBox = useRef(null);
  const hlsRef = useRef(null);
  const hideTimer = useRef();
  const flashTimer = useRef();
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(() => Number(getPref('tsu-vol', 1)) || 0);
  const [muted, setMuted] = useState(() => getPref('tsu-muted', 0) === 1);
  const [levels, setLevels] = useState([]);
  const [level, setLevel] = useState(-1);
  const [autoLevel, setAutoLevel] = useState(-1);
  // Speed is remembered for this viewer (in this browser); press and hold on a phone plays at 2× while held.
  const [speed, setSpeed] = useState(() => Math.min(4, Math.max(0.25, Number(getPref('tsu-speed', 1)) || 1)));
  const [hold2x, setHold2x] = useState(false);
  const [menu, setMenu] = useState(null); // null | 'main' | 'quality' | 'speed' | 'subs' | 'cc' | 'cc:<key>' | 'sleep'
  const [loop, setLoop] = useState(false);
  const [ambient, setAmbient] = useState(() => getPref('tsu-ambient', true));
  // Enhanced bitrate: the height picked (null = the normal playlist), and where to carry on after switching.
  const [premium, setPremium] = useState(null);
  const resume = useRef(null); // { t, play, level }
  const premiumTrack = enhanced.find((e) => e.height === premium);
  const activeSrc = premiumTrack ? premiumTrack.url : src;
  // Captions: remembered on/off and language, like YouTube. Until the viewer chooses (null), the video's default track shows.
  const [ccPref, setCcPref] = useState(() => { try { return localStorage.getItem('tsu-cc'); } catch { return null; } });
  const defaultTrack = subtitles.find((t) => t.default) || subtitles.find((t) => t.forced) || null;
  const ccTrack = ccPref === null ? defaultTrack
    : subtitles.find((t) => t.lang === ccPref) || (ccPref ? subtitles.find((t) => t.lang.split('-')[0] === ccPref.split('-')[0]) : null);
  const setCcLang = useCallback((lang) => { setCcPref(lang); try { localStorage.setItem('tsu-cc', lang); } catch { /* ignore */ } }, []);
  const [ccStyle, setCcStyle] = useState(() => ({ ...CC_DEFAULT, ...getPref('tsu-cc-style', {}) }));
  const [showUi, setShowUi] = useState(true);
  const [fs, setFs] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [hover, setHover] = useState(null); // { t, x } over the seek bar
  const [scrub, setScrub] = useState(null); // seconds while dragging the seek bar
  const [flash, setFlash] = useState(null); // { icon?, text? } in the middle of the player
  const [error, setError] = useState(null);
  const [pip, setPip] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [touchUi, setTouchUi] = useState(false); // used with a touch screen: bigger targets, tap shows the controls
  const [ripple, setRipple] = useState(null); // double-tap seek: { side, secs, key }
  const [ctx, setCtx] = useState(null); // right-click menu position
  const [stats, setStats] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [endState, setEndState] = useState(null); // null | 'countdown' | 'screen'
  const [count, setCount] = useState(COUNTDOWN);
  const [note, setNote] = useState(null); // "Paused by the sleep timer"
  const [resumeChip, setResumeChip] = useState(resumed && startAt > 5 && !live);
  const [, tick] = useState(0);
  const pipOk = typeof document !== 'undefined' && document.pictureInPictureEnabled && !live;
  const net = useRef({ bytes: 0, last: 0, lastAt: 0, rate: 0 });

  useEffect(() => { onVideo?.(video.current); return () => onVideo?.(null); }, [onVideo]);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const on = () => setPip(true); const off = () => setPip(false);
    v.addEventListener('enterpictureinpicture', on); v.addEventListener('leavepictureinpicture', off);
    return () => { v.removeEventListener('enterpictureinpicture', on); v.removeEventListener('leavepictureinpicture', off); };
  }, []);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    if (wrap.current) ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  // The browser's own picture-in-picture window: floats above other apps and tabs.
  const togglePip = useCallback(() => {
    const v = video.current;
    if (!v) return;
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    else v.requestPictureInPicture?.().catch(() => {});
  }, []);

  // ---- source
  useEffect(() => {
    const v = video.current;
    if (!v || !activeSrc) return;
    const r = resume.current;
    resume.current = null;
    const isPremium = activeSrc !== src;
    setError(null);
    if (!isPremium) { setLevels([]); setLevel(r?.level ?? -1); }
    let started = false;
    const at = r ? r.t : startAt;
    const seekStart = () => { if (!started && at > 0 && !live) { v.currentTime = at; } started = true; };
    const go = autoPlay || r?.play;
    if (Hls.isSupported()) {
      const hls = new Hls(live ? { lowLatencyMode: true, liveSyncDurationCount: 3 } : { capLevelToPlayerSize: !isPremium, startLevel: r?.level ?? -1, startPosition: at > 0 ? at : -1 });
      hlsRef.current = hls;
      hls.loadSource(activeSrc);
      hls.attachMedia(v);
      hls.on(Hls.Events.MANIFEST_PARSED, (_, d) => {
        // The menu always lists the normal ladder; an enhanced playlist has just its one level.
        if (!isPremium) setLevels(d.levels.map((l, i) => ({ i, h: Math.min(l.height, l.width) })).sort((a, b) => b.h - a.h));
        if (!isPremium && r?.level >= 0) hls.currentLevel = r.level;
        seekStart();
        if (go) v.play().catch(() => { v.muted = true; setMuted(true); v.play().catch(() => {}); });
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_, d) => setAutoLevel(d.level));
      // Codecs for Stats for nerds: video and audio tracks, or one muxed "audiovideo" track.
      hls.on(Hls.Events.BUFFER_CODECS, (_, d) => { net.current.codecs = Object.values(d || {}).map((x) => x?.codec).filter(Boolean).join(' / '); });
      hls.on(Hls.Events.FRAG_LOADED, (_, d) => { net.current.bytes += d.frag?.stats?.total || d.frag?.stats?.loaded || 0; });
      hls.on(Hls.Events.ERROR, (_, d) => {
        if (!d.fatal) return;
        if (d.type === Hls.ErrorTypes.NETWORK_ERROR) setTimeout(() => hls.startLoad(), 1500);
        else if (d.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else setError('This video can’t be played right now.');
      });
      return () => { hls.destroy(); hlsRef.current = null; };
    }
    v.src = activeSrc; // Safari / iOS native HLS
    const onMeta = () => { seekStart(); if (go) v.play().catch(() => {}); };
    v.addEventListener('loadedmetadata', onMeta, { once: true });
    return () => v.removeEventListener('loadedmetadata', onMeta);
  }, [activeSrc, live]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { const v = video.current; if (v) { v.volume = volume; v.muted = muted; } setPref('tsu-vol', volume); setPref('tsu-muted', muted ? 1 : 0); }, [volume, muted]);
  useEffect(() => {
    const v = video.current;
    const rate = hold2x ? 2 : speed;
    if (v) { v.playbackRate = rate; v.defaultPlaybackRate = rate; } // default too, so switching playlists keeps it
    if (!live) setPref('tsu-speed', speed);
  }, [speed, hold2x, live, activeSrc]);
  useEffect(() => { if (video.current) video.current.loop = loop; }, [loop]);
  useEffect(() => { setPref('tsu-cc-style', ccStyle); }, [ccStyle]);
  useEffect(() => { if (!resumeChip) return undefined; const t = setTimeout(() => setResumeChip(false), 8000); return () => clearTimeout(t); }, [resumeChip]);

  // Exactly the chosen track is active ("hidden": the browser tracks cues, the player draws them). Chrome turns tracks
  // on by itself while a source loads (and when tracks are added), so the choice is applied again on every change.
  useEffect(() => {
    const v = video.current;
    const tt = v?.textTracks;
    if (!tt) return undefined;
    const apply = () => {
      for (let i = 0; i < tt.length; i++) {
        const want = ccTrack && tt[i].id === `sub-${ccTrack.id}` ? 'hidden' : 'disabled';
        if (tt[i].mode !== want) tt[i].mode = want;
      }
    };
    apply();
    tt.addEventListener('change', apply);
    tt.addEventListener('addtrack', apply);
    v.addEventListener('loadedmetadata', apply);
    return () => { tt.removeEventListener('change', apply); tt.removeEventListener('addtrack', apply); v.removeEventListener('loadedmetadata', apply); };
  }, [ccTrack, subtitles]);
  // The active cues, drawn in our own box (getCueAsHTML keeps <i>, <b> and the like, and nothing else).
  useEffect(() => {
    const tt = video.current?.textTracks;
    const box = cueBox.current;
    const tr = ccTrack && tt ? [...tt].find((x) => x.id === `sub-${ccTrack.id}`) : null;
    if (!box) return undefined;
    if (!tr) { box.replaceChildren(); return undefined; }
    const show = () => box.replaceChildren(...[...(tr.activeCues || [])].map((c) => {
      const line = document.createElement('span');
      line.className = 'tsu-cue';
      line.appendChild(c.getCueAsHTML());
      return line;
    }));
    tr.addEventListener('cuechange', show);
    show();
    return () => tr.removeEventListener('cuechange', show);
  }, [ccTrack, subtitles]);
  const toggleCc = useCallback(() => {
    if (!subtitles.length) return;
    setCcLang(ccTrack ? '' : (ccPref || defaultTrack?.lang || subtitles.find((t) => t.lang.startsWith(navigator.language.split('-')[0]))?.lang || subtitles[0].lang));
  }, [subtitles, ccTrack, ccPref, defaultTrack, setCcLang]);

  // ---- progress reporting (every 10s and on pause)
  const lastReport = useRef(0);
  const report = useCallback((force) => {
    const v = video.current;
    if (!v || live || !onProgress) return;
    if (force || Math.abs(v.currentTime - lastReport.current) >= 10) {
      lastReport.current = v.currentTime;
      onProgress(v.currentTime, v.duration);
    }
  }, [live, onProgress]);
  useEffect(() => () => report(true), [report]);

  // ---- UI visibility and feedback
  const poke = useCallback(() => {
    setShowUi(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => { if (!video.current?.paused) { setShowUi(false); setMenu(null); } }, touchUi ? 3500 : 2600);
  }, [touchUi]);
  const flashIt = useCallback((f) => { clearTimeout(flashTimer.current); setFlash(f); flashTimer.current = setTimeout(() => setFlash(null), 650); }, []);

  const toggle = useCallback(() => {
    const v = video.current;
    if (!v) return;
    if (v.paused) { v.play().catch(() => {}); flashIt({ icon: 'play' }); } else { v.pause(); flashIt({ icon: 'pause' }); }
  }, [flashIt]);
  const seekTo = useCallback((t) => { const v = video.current; if (v && !live) v.currentTime = Math.max(0, Math.min(v.duration || 0, t)); }, [live]);
  const seekBy = useCallback((s) => { const v = video.current; if (v) seekTo(v.currentTime + s); poke(); }, [seekTo, poke]);
  const toggleFs = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen(); else wrap.current?.requestFullscreen?.();
  }, []);
  const stepSpeed = useCallback((dir) => {
    const s = speed;
    const next = dir > 0 ? (SPEEDS.find((x) => x > s + 1e-6) ?? s) : ([...SPEEDS].reverse().find((x) => x < s - 1e-6) ?? s);
    setSpeed(next);
    flashIt({ text: `${speedName(next)}${next === 1 ? '' : '×'}` });
  }, [speed, flashIt]);
  const nudgeVolume = useCallback((d) => {
    const n = Math.max(0, Math.min(1, Math.round((volume + d) * 100) / 100));
    setVolume(n); setMuted(n === 0);
    flashIt({ text: `${Math.round(n * 100)}%` });
  }, [volume, flashIt]);
  const nudgeCaptions = useCallback((d) => {
    const i = CC_SIZES.indexOf(ccStyle.size);
    const n = CC_SIZES[Math.max(0, Math.min(CC_SIZES.length - 1, (i < 0 ? 2 : i) + d))];
    setCcStyle((st) => ({ ...st, size: n }));
    flashIt({ text: `Captions ${n * 100}%` });
  }, [ccStyle.size, flashIt]);
  const setAmbientPref = (on) => { setAmbient(on); setPref('tsu-ambient', on); window.dispatchEvent(new CustomEvent('tsu-ambient', { detail: on })); };

  useEffect(() => {
    const on = () => setFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);

  // ---- keyboard: YouTube's shortcuts (? lists them)
  useEffect(() => {
    const k = (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e.target) || typing(document.activeElement)) return;
      if (document.querySelector('[data-modal]')) return; // a dialog is open (share, save, shortcuts…)
      const v = video.current;
      if (!v) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      // The mini player shares the page with other content: only k (play/pause), m (mute) and i (expand).
      if (mini) {
        if (key === 'k') toggle(); else if (key === 'm') setMuted((m) => !m); else if (key === 'i') onExpand?.();
        return;
      }
      const inPlayer = wrap.current?.contains(document.activeElement);
      const hit = () => { e.preventDefault(); poke(); };
      if (key === 'k' || key === ' ') { hit(); toggle(); }
      else if (e.key === '?') { e.preventDefault(); setKeysOpen(true); }
      else if (live) { if (key === 'f') toggleFs(); else if (key === 'm') setMuted((m) => !m); else if (key === 'c') toggleCc(); }
      else if (key === 'j') { hit(); seekBy(-10); flashIt({ text: '−10 s' }); }
      else if (key === 'l') { hit(); seekBy(10); flashIt({ text: '+10 s' }); }
      else if (key === 'ArrowLeft') { hit(); seekBy(-5); flashIt({ text: '−5 s' }); }
      else if (key === 'ArrowRight') { hit(); seekBy(5); flashIt({ text: '+5 s' }); }
      else if (key === 'Home') { hit(); seekTo(0); }
      else if (key === 'End') { hit(); seekTo(v.duration); }
      else if ((e.key === ',' || e.key === '.') && v.paused) { hit(); seekTo(v.currentTime + (e.key === '.' ? 1 : -1) / (hlsRef.current?.levels?.[hlsRef.current.currentLevel]?.frameRate || 30)); }
      else if (e.key === '<' || e.key === '>') { hit(); stepSpeed(e.key === '>' ? 1 : -1); }
      else if (/^[0-9]$/.test(key) && v.duration) { hit(); seekTo((Number(key) / 10) * v.duration); }
      else if (key === 'ArrowUp' && inPlayer) { hit(); nudgeVolume(0.05); }
      else if (key === 'ArrowDown' && inPlayer) { hit(); nudgeVolume(-0.05); }
      else if (key === 'f') toggleFs();
      else if (key === 'm') { setMuted((m) => !m); }
      else if (key === 'c') { toggleCc(); }
      else if (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_') {
        if (!ccTrack) return;
        e.preventDefault();
        nudgeCaptions(e.key === '+' || e.key === '=' ? 1 : -1);
      }
      else if (key === 't') onTheater?.();
      else if (key === 'n' && e.shiftKey) onNext?.();
      else if (key === 'p' && e.shiftKey) onPrev?.();
      else if (key === 'i') document.dispatchEvent(new CustomEvent('tsu-miniplayer'));
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [toggle, seekBy, seekTo, toggleFs, onTheater, onNext, onPrev, poke, live, toggleCc, ccTrack, mini, onExpand, stepSpeed, flashIt, nudgeVolume, nudgeCaptions]);

  // The settings menu closes with Esc or a click anywhere else.
  useEffect(() => {
    if (!menu) return undefined;
    const out = (e) => { if (!e.target.closest?.('[data-settings-menu],[data-settings-button]')) setMenu(null); };
    const esc = (e) => { if (e.key === 'Escape') setMenu(null); };
    document.addEventListener('pointerdown', out);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', out); document.removeEventListener('keydown', esc); };
  }, [menu]);

  // ---- sleep timer: checked every few seconds; "end of video" stops at the end instead of autoplaying
  useEffect(() => {
    const t = setInterval(() => {
      if (sleep.at && Date.now() >= sleep.at) { sleep.at = 0; video.current?.pause(); setNote('Paused by the sleep timer'); setShowUi(true); }
      tick((n) => n + 1);
    }, sleep.at ? 1000 : 5000);
    return () => clearInterval(t);
  }, [menu]);
  const sleepLabel = sleep.end ? 'End of video' : sleep.at ? `${Math.max(1, Math.ceil((sleep.at - Date.now()) / 60e3))} min left` : 'Off';
  const setSleep = (m) => { sleep.at = typeof m === 'number' ? Date.now() + m * 60e3 : 0; sleep.end = m === 'end'; setMenu(null); tick((n) => n + 1); };

  // ---- the end: countdown to the next video, or the end screen
  const handleEnded = () => {
    report(true);
    onEnded?.();
    if (mini) return; // the mini player keeps its own queue (GlobalPlayer)
    if (sleep.end) { sleep.end = false; setNote('Stopped by the sleep timer'); return; }
    if (autoplayNext && nextVideo && onNext) { setCount(COUNTDOWN); setEndState('countdown'); }
    else if (suggestions.length || nextVideo) setEndState('screen');
  };
  useEffect(() => {
    if (endState !== 'countdown') return undefined;
    if (count <= 0) { setEndState(null); onNext?.(); return undefined; }
    const t = setTimeout(() => setCount((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [endState, count, onNext]);

  // ---- seek bar: chapters split it into segments; hover (or drag, on phones too) shows the frame, time and chapter
  const segs = useMemo(() => (chapters?.length && dur
    ? chapters.map((c, i) => ({ start: c.start, end: Math.min(dur, chapters[i + 1]?.start ?? dur), title: c.title }))
    : [{ start: 0, end: dur || 1, title: '' }]), [chapters, dur]);
  const shownTime = scrub ?? time;
  const curChapter = chapters?.length ? chapters[chapterAt(chapters, shownTime)] : null;
  const fracAt = (clientX) => { const r = bar.current.getBoundingClientRect(); return Math.max(0, Math.min(1, (clientX - r.left) / r.width)); };
  const dragging = useRef(false);
  const barDown = (e) => {
    if (live || !dur) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    dragging.current = true;
    const f = fracAt(e.clientX);
    setScrub(f * dur); setHover({ t: f * dur, x: f * bar.current.offsetWidth });
    poke();
  };
  const barMove = (e) => {
    if (live || !dur) return;
    const f = fracAt(e.clientX);
    setHover({ t: f * dur, x: f * bar.current.offsetWidth });
    if (dragging.current) { setScrub(f * dur); poke(); }
  };
  const barUp = (e) => {
    if (!dragging.current) return;
    dragging.current = false;
    seekTo(fracAt(e.clientX) * dur);
    setScrub(null);
    if (e.pointerType !== 'mouse') setHover(null);
  };
  const fill = (s, x) => `${Math.max(0, Math.min(1, (x - s.start) / Math.max(0.001, s.end - s.start))) * 100}%`;
  const hoverChapter = hover && chapters?.length ? chapters[chapterAt(chapters, hover.t)] : null;
  const previewW = storyboard?.w || 0;
  const previewLeft = hover ? Math.max(previewW / 2, Math.min((bar.current?.offsetWidth || 0) - previewW / 2, hover.x)) : 0;

  // ---- touch: tap shows the controls, double-tap a side skips 10 s (and keeps adding while you tap), hold for 2×,
  // swipe down to leave full screen. The mouse: click plays/pauses, double-click is full screen.
  const g = useRef({});
  const gestureDown = (e) => {
    g.current.down = { x: e.clientX, y: e.clientY, type: e.pointerType };
    g.current.type = e.pointerType;
    if (e.pointerType !== 'mouse') g.current.touchAt = Date.now();
    if (e.pointerType === 'mouse') return;
    clearTimeout(g.current.hold);
    g.current.hold = setTimeout(() => { if (!video.current?.paused && !live) { g.current.holding = true; setHold2x(true); } }, 500);
  };
  const gestureMove = (e) => {
    const d = g.current.down;
    if (d && (Math.abs(e.clientX - d.x) > 12 || Math.abs(e.clientY - d.y) > 12)) clearTimeout(g.current.hold);
  };
  const gestureUp = (e) => {
    clearTimeout(g.current.hold);
    const d = g.current.down;
    g.current.down = null;
    if (!d) return;
    if (g.current.holding) { g.current.holding = false; setHold2x(false); return; }
    if (d.type === 'mouse') { if (e.button === 0) toggle(); return; }
    setTouchUi(true);
    const dy = e.clientY - d.y;
    if (fs && dy > 80) { document.exitFullscreen?.(); return; }
    if (Math.abs(dy) > 12 || Math.abs(e.clientX - d.x) > 12) return;
    const r = wrap.current.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width;
    const side = fx < 0.35 ? 'left' : fx > 0.65 ? 'right' : 'mid';
    const now = Date.now();
    const last = g.current.last;
    const chaining = g.current.ripple && g.current.ripple.side === side && now < g.current.rippleUntil;
    if (side !== 'mid' && !live && (chaining || (last && now - last.t < 300 && last.side === side))) {
      clearTimeout(g.current.single);
      seekBy(side === 'left' ? -10 : 10);
      const secs = (chaining ? g.current.ripple.secs : 0) + 10;
      g.current.ripple = { side, secs, key: now };
      g.current.rippleUntil = now + 700;
      setRipple(g.current.ripple);
      clearTimeout(g.current.rippleOff);
      g.current.rippleOff = setTimeout(() => { g.current.ripple = null; setRipple(null); }, 750);
      g.current.last = null;
      return;
    }
    g.current.last = { t: now, side };
    clearTimeout(g.current.single);
    g.current.single = setTimeout(() => { if (showUiRef.current && !video.current?.paused) { setShowUi(false); setMenu(null); } else poke(); }, 280);
  };
  const showUiRef = useRef(showUi);
  showUiRef.current = showUi;

  // ---- right-click menu and Stats for nerds
  const pageUrl = () => `${location.origin}/watch?v=${videoId}`;
  const copy = (text, what) => { navigator.clipboard?.writeText(text).catch(() => {}); setNote(`${what} copied`); setTimeout(() => setNote((n) => (n === `${what} copied` ? null : n)), 1800); };
  const onContext = (e) => {
    if (ctx || mini) { setCtx(null); return; } // second right-click: the browser's own menu
    e.preventDefault();
    const r = wrap.current.getBoundingClientRect();
    setCtx({ x: Math.min(e.clientX - r.left, r.width - 264), y: Math.min(e.clientY - r.top, Math.max(0, r.height - 230)) });
  };
  const ctxItems = [
    !live && { label: 'Loop', icon: 'refresh', checked: loop, onClick: () => setLoop((x) => !x) },
    videoId && { label: 'Copy video URL', icon: 'link', onClick: () => copy(pageUrl(), 'Video URL') },
    videoId && !live && { label: 'Copy video URL at current time', icon: 'clock', onClick: () => copy(`${pageUrl()}&t=${Math.floor(video.current?.currentTime || 0)}`, 'URL at current time') },
    { label: 'Stats for nerds', icon: 'info', onClick: () => setStats(true) },
    { label: 'Keyboard shortcuts', icon: 'apps', onClick: () => setKeysOpen(true) },
  ].filter(Boolean);
  const getStats = useCallback(() => {
    const v = video.current;
    const hls = hlsRef.current;
    if (!v) return [];
    const n = net.current;
    const nowMs = performance.now();
    if (nowMs - n.lastAt > 900) { n.rate = n.lastAt ? ((n.bytes - n.last) * 1000) / (nowMs - n.lastAt) : 0; n.last = n.bytes; n.lastAt = nowMs; }
    const q = v.getVideoPlaybackQuality?.() || {};
    const cur = hls?.levels?.[hls.currentLevel];
    const opt = hls?.levels?.[hls.autoLevelEnabled ? hls.nextAutoLevel : hls.currentLevel];
    let ahead = 0;
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.1 && v.buffered.end(i) > v.currentTime) ahead = v.buffered.end(i) - v.currentTime;
    const dpr = window.devicePixelRatio || 1;
    const fps = cur?.frameRate || Number(cur?.attrs?.['FRAME-RATE']) || '';
    return [
      ['Video ID', videoId || '—'],
      ['Viewport / Frames', `${Math.round(size.w)}x${Math.round(size.h)}*${dpr} / ${q.droppedVideoFrames ?? 0} dropped of ${q.totalVideoFrames ?? 0}`],
      ['Current / Optimal Res', `${v.videoWidth}x${v.videoHeight}${fps ? `@${Math.round(fps)}` : ''} / ${opt ? `${opt.width}x${opt.height}` : `${v.videoWidth}x${v.videoHeight}`}`],
      ['Codecs', (cur && [cur.videoCodec, cur.audioCodec].filter(Boolean).join(' / ')) || n.codecs || '—'],
      ['Connection Speed', hls ? `${Math.round(hls.bandwidthEstimate / 1000).toLocaleString()} Kbps` : '—'],
      ['Network Activity', `${Math.round(n.rate / 1024).toLocaleString()} KB/s · ${(n.bytes / 1048576).toFixed(1)} MB loaded`],
      ['Buffer Health', `${ahead.toFixed(2)} s`],
      ['Enhanced bitrate', premiumTrack ? `on (${premiumTrack.label})` : enhanced.length ? 'off (available)' : 'not available'],
      ['Speed / Volume', `${(hold2x ? 2 : speed)}× / ${muted ? 'muted' : `${Math.round(volume * 100)}%`}`],
    ];
  }, [videoId, size, premiumTrack, enhanced.length, hold2x, speed, muted, volume]);

  const pct = dur ? (time / dur) * 100 : 0;
  // Switching to or from an enhanced playlist reloads the player where it was; normal levels switch in place.
  const reloadAt = (patch) => { const v = video.current; resume.current = { t: v?.currentTime || 0, play: v ? !v.paused : true, ...patch }; };
  const setLevelTo = (i) => {
    if (premium) { reloadAt({ level: i }); setPremium(null); setLevel(i); }
    else { setLevel(i); if (hlsRef.current) hlsRef.current.currentLevel = i; }
    setMenu(null);
  };
  const setPremiumTo = (h) => { if (h !== premium) { reloadAt({}); setPremium(h); } setMenu(null); };
  const curH = premium || levels.find((l) => l.i === (level === -1 ? autoLevel : level))?.h;
  const qualityName = premiumTrack ? premiumTrack.label : level === -1 ? `Auto${curH ? ` (${curH}p${curH >= 2160 ? ' 4K' : ''})` : ''}` : `${curH}p${curH >= 2160 ? ' 4K' : ''}`;
  const qualityItems = [...levels.flatMap((l) => [
    ...enhanced.filter((e) => e.height === l.h).map((e) => ({ key: `e${e.height}`, label: e.label, on: premium === e.height, pick: () => setPremiumTo(e.height), premium: true })),
    { key: l.i, label: qualityLabel(l.h), on: !premium && level === l.i, pick: () => setLevelTo(l.i) },
  ]), { key: 'auto', label: 'Auto', on: !premium && level === -1, pick: () => setLevelTo(-1) }];

  const Row = ({ label, value, onClick, sw }) => (
    <button type="button" onClick={onClick} className="w-full flex justify-between items-center gap-3 px-4 h-10 hover:bg-white/10" role={sw !== undefined ? 'switch' : undefined} aria-checked={sw}>
      <span>{label}</span>
      {sw !== undefined
        ? <span className={`w-8 h-4 rounded-full relative transition-colors ${sw ? 'bg-white' : 'bg-white/30'}`}><span className={`absolute top-0.5 w-3 h-3 rounded-full transition-all ${sw ? 'left-[18px] bg-black' : 'left-0.5 bg-white'}`} /></span>
        : <span className="text-white/70 truncate ml-3 flex items-center gap-1">{value}<Icon name="chevronRight" size={18} /></span>}
    </button>
  );
  const Pick = ({ on, children, onClick }) => (
    <button type="button" onClick={onClick} className="w-full flex items-center gap-3 px-4 h-9 hover:bg-white/10"><span className="w-5">{on && <Icon name="check" size={18} />}</span><span className="truncate">{children}</span></button>
  );
  const Back = ({ to, children }) => <button type="button" onClick={() => setMenu(to)} className="w-full flex items-center gap-2 px-3 h-10 border-b border-white/15 mb-1 hover:bg-white/10 font-medium"><Icon name="chevronLeft" size={20} />{children}</button>;
  const ccKey = menu?.startsWith('cc:') ? menu.slice(3) : null;
  const ccOpt = ccKey && CC_OPTIONS.find((o) => o[0] === ccKey);
  const big = touchUi ? 'w-12 h-12' : 'w-11 h-12';

  return (
    <div ref={wrap} tabIndex={-1} onMouseMove={() => { if (Date.now() - (g.current.touchAt || 0) > 1000) poke(); }} /* phones send a mouse move after each tap */ onMouseLeave={() => !video.current?.paused && !dragging.current && Date.now() - (g.current.touchAt || 0) > 1000 && setShowUi(false)} onContextMenu={onContext}
      data-player data-ui={showUi ? 'shown' : 'hidden'} className={`group/player relative bg-black overflow-hidden outline-none select-none touch-manipulation ${showUi ? '' : 'cursor-none'} ${className}`}>
      <video ref={video} poster={poster} playsInline className="w-full h-full object-contain"
        onPlay={() => { setPlaying(true); setEndState(null); setNote(null); poke(); onPlay?.(); }}
        onPause={() => { setPlaying(false); setShowUi(true); report(true); }}
        onTimeUpdate={(e) => { setTime(e.currentTarget.currentTime); report(false); }}
        onDurationChange={(e) => setDur(e.currentTarget.duration)}
        onSeeking={() => endState && setEndState(null)}
        onProgress={(e) => { const b = e.currentTarget.buffered; if (b.length) setBuffered(b.end(b.length - 1)); }}
        onWaiting={() => setWaiting(true)} onPlaying={() => setWaiting(false)} onCanPlay={() => setWaiting(false)}
        onEnded={handleEnded}>
        {subtitles.map((t) => <track key={t.id} id={`sub-${t.id}`} kind="subtitles" srcLang={t.lang} label={t.label} src={t.url} />)}
      </video>

      {/* gestures (taps, double-taps, hold, swipe; clicks with the mouse) */}
      <div className="absolute inset-0" data-gesture onPointerDown={gestureDown} onPointerMove={gestureMove} onPointerUp={gestureUp}
        onPointerCancel={() => { clearTimeout(g.current.hold); if (g.current.holding) { g.current.holding = false; setHold2x(false); } g.current.down = null; }}
        onDoubleClick={() => { if (g.current.type !== 'mouse') return; if (mini) onExpand?.(); else toggleFs(); }} />

      {/* captions, raised above the controls while they show */}
      <div ref={cueBox} className="tsu-cues transition-[bottom] duration-200" data-captions style={{ ...cueVars(ccStyle, size.h), bottom: showUi && !mini ? (touchUi ? 76 : 64) : 16 }} />

      {waiting && !error && <div className="absolute inset-0 grid place-items-center pointer-events-none"><div className="w-14 h-14 rounded-full border-4 border-white/30 border-t-white animate-spin" /></div>}
      {error && <div className="absolute inset-0 grid place-items-center text-white bg-black/70 text-lg px-6 text-center">{error}</div>}
      {flash && (
        <div className="absolute inset-0 grid place-items-center pointer-events-none" data-flash>
          {flash.icon ? <span className="w-16 h-16 rounded-full bg-black/50 grid place-items-center animate-ping [animation-iteration-count:1]"><Icon name={flash.icon} size={36} className="text-white" /></span>
            : <span className="rounded-lg bg-black/60 text-white text-lg font-medium px-4 py-2">{flash.text}</span>}
        </div>
      )}
      {hold2x && <div className="absolute top-3 left-1/2 -translate-x-1/2 rounded-full bg-black/60 text-white text-sm px-3 py-1 pointer-events-none" data-hold2x>2× ▶▶</div>}
      {ripple && (
        <div key={ripple.key} className={`absolute inset-y-0 ${ripple.side === 'left' ? 'left-0 rounded-r-[50%]' : 'right-0 rounded-l-[50%]'} w-[38%] bg-white/15 grid place-items-center pointer-events-none tsu-ripple`} data-ripple={ripple.side}>
          <span className="text-white text-sm font-medium flex flex-col items-center"><span className="text-lg">{ripple.side === 'left' ? '◀◀◀' : '▶▶▶'}</span>{ripple.secs} seconds</span>
        </div>
      )}
      {note && <div className="absolute top-3 left-1/2 -translate-x-1/2 rounded-lg bg-black/75 text-white text-sm px-3 py-1.5 z-20" data-note>{note}</div>}
      {resumeChip && !mini && !endState && (
        <div className="absolute left-3 bottom-16 z-10 rounded-full bg-black/75 text-white text-xs flex items-center gap-2 pl-3 pr-1 py-1" data-resume>
          Resumed at {fmt(startAt)}
          <button type="button" onClick={() => { seekTo(0); setResumeChip(false); }} className="h-6 px-2.5 rounded-full bg-white/20 hover:bg-white/30 font-medium">Start over</button>
        </div>
      )}

      {pip && <div className="absolute inset-0 grid place-items-center bg-black text-white/80 text-sm text-center px-4">Playing in picture-in-picture<button type="button" onClick={togglePip} className="absolute bottom-4 px-3 h-8 rounded-full bg-white/15 hover:bg-white/25">Bring it back</button></div>}
      {endState === 'countdown' && nextVideo && <Countdown next={nextVideo} seconds={count} total={COUNTDOWN} onCancel={() => setEndState(suggestions.length ? 'screen' : null)} onPlay={() => { setEndState(null); onNext?.(); }} />}
      {endState === 'screen' && <EndScreen suggestions={suggestions.length ? suggestions : [nextVideo]} onPick={(s) => onPick?.(s)} onReplay={() => { setEndState(null); seekTo(0); video.current?.play().catch(() => {}); }} />}
      {stats && <StatsPanel get={getStats} onClose={() => setStats(false)} />}
      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={ctxItems} onClose={() => setCtx(null)} />}
      <ShortcutsDialog open={keysOpen} onClose={() => setKeysOpen(false)} />

      {mini ? (
        <div className={`absolute inset-0 transition-opacity duration-200 pointer-events-none ${showUi || !playing ? 'opacity-100' : 'opacity-0'}`}>
          <div className="absolute inset-0 bg-black/30" />
          <button type="button" onClick={onExpand} className="pointer-events-auto absolute left-2 top-2 w-9 h-9 grid place-items-center rounded-full text-white hover:bg-white/15" title="Expand (i)" aria-label="Expand"><Icon name="expand" size={22} /></button>
          <button type="button" onClick={onClose} className="pointer-events-auto absolute right-2 top-2 w-9 h-9 grid place-items-center rounded-full text-white hover:bg-white/15" title="Close" aria-label="Close mini player"><Icon name="close" size={24} /></button>
          <button type="button" onClick={toggle} className="pointer-events-auto absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-14 h-14 grid place-items-center rounded-full text-white hover:bg-white/15" aria-label={playing ? 'Pause (k)' : 'Play (k)'}><Icon name={playing ? 'pause' : 'play'} size={40} /></button>
          {onNext && <button type="button" onClick={onNext} className="pointer-events-auto absolute left-1/2 top-1/2 translate-x-8 -translate-y-1/2 w-11 h-11 grid place-items-center rounded-full text-white hover:bg-white/15" aria-label="Next"><Icon name="next" size={28} /></button>}
          {pipOk && <button type="button" onClick={togglePip} className="pointer-events-auto absolute right-2 bottom-3 w-9 h-9 grid place-items-center rounded-full text-white hover:bg-white/15" title="Picture-in-picture" aria-label="Picture-in-picture"><Icon name="pip" size={20} /></button>}
          <span className="absolute left-3 bottom-3 text-white text-xs tabular-nums">{fmt(time)} / {fmt(dur)}</span>
        </div>
      ) : null}
      {mini && !live && <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/25 pointer-events-none"><div className="h-full bg-accent" style={{ width: `${pct}%` }} /></div>}

      {/* touch: big play/pause in the middle while the controls show */}
      {touchUi && !mini && showUi && !endState && (
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center gap-8 text-white">
          {onPrev && <button type="button" onClick={onPrev} className="w-12 h-12 grid place-items-center rounded-full bg-black/40" aria-label="Previous"><Icon name="next" size={28} className="rotate-180" /></button>}
          <button type="button" onClick={toggle} className="w-16 h-16 grid place-items-center rounded-full bg-black/40" aria-label={playing ? 'Pause' : 'Play'} data-center-play><Icon name={playing ? 'pause' : 'play'} size={40} /></button>
          {onNext && <button type="button" onClick={onNext} className="w-12 h-12 grid place-items-center rounded-full bg-black/40" aria-label="Next"><Icon name="next" size={28} /></button>}
        </div>
      )}

      {/* controls */}
      <div className={`absolute inset-x-0 bottom-0 transition-opacity duration-200 ${mini ? 'hidden' : ''} ${showUi || !playing ? 'opacity-100' : 'opacity-0 pointer-events-none'}`} data-controls>
        <div className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/80 to-transparent pointer-events-none" />
        <div className="relative px-3">
          {!live && (
            <div ref={bar} className={`relative ${touchUi ? 'h-7' : 'h-4'} flex items-center cursor-pointer group/bar touch-none`} data-seekbar
              onPointerDown={barDown} onPointerMove={barMove} onPointerUp={barUp} onPointerLeave={() => !dragging.current && setHover(null)}>
              <div className="relative w-full flex gap-[2px] items-center">
                {segs.map((s) => {
                  const active = hover && hover.t >= s.start && hover.t < s.end;
                  return (
                    <div key={s.start} className={`relative bg-white/25 transition-[height] ${active || scrub !== null ? 'h-[6px]' : 'h-[3px] group-hover/bar:h-[5px]'}`} style={{ width: `${((s.end - s.start) / (dur || 1)) * 100}%` }} data-segment={s.title || undefined}>
                      <div className="absolute inset-y-0 left-0 bg-white/40" style={{ width: fill(s, buffered) }} />
                      {hover && <div className="absolute inset-y-0 left-0 bg-white/50" style={{ width: fill(s, hover.t) }} />}
                      <div className="absolute inset-y-0 left-0 bg-accent" style={{ width: fill(s, shownTime) }} />
                    </div>
                  );
                })}
                <div className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-accent transition-transform pointer-events-none ${scrub !== null || touchUi ? 'scale-100' : 'scale-0 group-hover/bar:scale-100'}`} style={{ left: `${dur ? (shownTime / dur) * 100 : 0}%` }} />
              </div>
              {hover && (
                <div className="absolute bottom-6 -translate-x-1/2 flex flex-col items-center pointer-events-none" style={{ left: storyboard ? previewLeft : hover.x }} data-preview>
                  {storyboard && <StoryboardFrame sb={storyboard} t={hover.t} className="rounded-md border-2 border-white shadow-lg" />}
                  {hoverChapter && <span className="mt-1 text-white text-xs font-medium max-w-[200px] truncate drop-shadow" data-preview-chapter>{hoverChapter.title}</span>}
                  <span className="mt-0.5 rounded bg-black/80 text-white text-xs px-2 py-0.5 tabular-nums" data-preview-time>{fmt(hover.t)}</span>
                </div>
              )}
            </div>
          )}
          <div className="flex items-center gap-1 h-12 text-white">
            <button type="button" onClick={toggle} className="w-12 h-12 grid place-items-center" aria-label={playing ? 'Pause (k)' : 'Play (k)'} title={playing ? 'Pause (k)' : 'Play (k)'}><Icon name={playing ? 'pause' : 'play'} size={30} /></button>
            {onNext && <button type="button" onClick={onNext} className="w-10 h-12 grid place-items-center" title="Next (Shift+N)" aria-label="Next video"><Icon name="next" size={28} /></button>}
            <div className="flex items-center group/vol">
              <button type="button" onClick={() => setMuted((m) => !m)} className="w-10 h-12 grid place-items-center" title="Mute (m)"><Icon name={muted || volume === 0 ? 'mute' : 'volume'} size={26} /></button>
              <input type="range" min={0} max={1} step={0.01} value={muted ? 0 : volume} aria-label="Volume"
                onChange={(e) => { setVolume(Number(e.target.value)); setMuted(Number(e.target.value) === 0); }}
                className="tsu-range w-0 opacity-0 group-hover/vol:w-16 group-hover/vol:opacity-100 focus:w-16 focus:opacity-100 transition-all duration-200" style={{ '--p': `${(muted ? 0 : volume) * 100}%` }} />
            </div>
            {live ? (
              <span className="ml-2 flex items-center gap-1.5 text-sm"><span className="w-2 h-2 rounded-full bg-live" />LIVE</span>
            ) : (
              <span className="ml-2 text-[13px] tabular-nums whitespace-nowrap flex items-center min-w-0" data-time>
                {fmt(shownTime)} / {fmt(dur)}
                {curChapter && (
                  <button type="button" onClick={onChapters} className="ml-2 flex items-center min-w-0 hover:text-white/80" title="View chapters" data-chapter-title>
                    <span className="mr-1.5">•</span><span className="truncate max-w-[22vw] min-w-[3.5em]">{curChapter.title}</span><Icon name="chevronRight" size={18} />
                  </button>
                )}
              </span>
            )}
            <div className="flex-1" />
            {onAutoplayNext && !live && (
              <button type="button" role="switch" aria-checked={autoplayNext} onClick={() => onAutoplayNext(!autoplayNext)} className="hidden sm:grid w-11 h-12 place-items-center" title={autoplayNext ? 'Autoplay is on' : 'Autoplay is off'} data-autoplay-toggle>
                <span className={`w-8 h-3.5 rounded-full relative ${autoplayNext ? 'bg-white/70' : 'bg-white/30'}`}><span className={`absolute -top-[3px] w-5 h-5 rounded-full grid place-items-center transition-all ${autoplayNext ? 'left-3 bg-white text-black' : '-left-1 bg-[#717171] text-white'}`}><Icon name={autoplayNext ? 'play' : 'pause'} size={12} /></span></span>
              </button>
            )}
            {subtitles.length > 0 && (
              <button type="button" onClick={toggleCc} className={`${big} grid place-items-center relative`} title={`Subtitles/closed captions (c)${ccTrack ? ` — ${ccTrack.label}` : ''}`} aria-pressed={!!ccTrack}>
                <Icon name="cc" size={26} />
                {ccTrack && <span className="absolute bottom-2.5 left-2.5 right-2.5 h-[3px] rounded bg-accent" />}
              </button>
            )}
            <div className="relative">
              <button type="button" onClick={() => setMenu(menu ? null : 'main')} className={`${big} grid place-items-center relative`} title="Settings" aria-label="Settings" data-settings-button>
                <Icon name="settings" size={24} className={`transition-transform ${menu ? 'rotate-45' : ''}`} />
                {curH >= 720 && <span className="absolute top-2.5 right-1 bg-accent text-[8px] font-bold px-0.5 rounded-sm leading-3">{curH >= 2160 ? '4K' : 'HD'}</span>}
              </button>
              {menu && (
                <div className="absolute bottom-14 right-0 w-72 rounded-xl bg-[#1c1c1c]/95 py-2 text-sm shadow-xl overflow-y-auto" style={{ maxHeight: Math.max(160, size.h - 70) }} data-settings-menu>
                  {menu === 'main' && (
                    <>
                      {!live && ambientAllowed() && <Row label="Ambient mode" sw={ambient} onClick={() => setAmbientPref(!ambient)} />}
                      {!live && <Row label="Loop" sw={loop} onClick={() => setLoop((x) => !x)} />}
                      <Row label="Sleep timer" value={sleepLabel} onClick={() => setMenu('sleep')} />
                      {!live && <Row label="Playback speed" value={speedName(speed)} onClick={() => setMenu('speed')} />}
                      {subtitles.length > 0 && <Row label={`Subtitles/CC (${subtitles.length})`} value={ccTrack ? ccTrack.label : 'Off'} onClick={() => setMenu('subs')} />}
                      {levels.length > 0 && <Row label="Quality" value={qualityName} onClick={() => setMenu('quality')} />}
                    </>
                  )}
                  {menu === 'speed' && (
                    <>
                      <Back to="main">Playback speed</Back>
                      <div className="px-4 py-2" data-custom-speed>
                        <div className="flex justify-between text-xs text-white/70 mb-1"><span>Custom</span><b className="text-white">{speed.toFixed(2)}×</b></div>
                        <input type="range" min={0.25} max={4} step={0.05} value={speed} aria-label="Custom speed" onChange={(e) => setSpeed(Number(e.target.value))}
                          className="tsu-range w-full" style={{ '--p': `${((speed - 0.25) / 3.75) * 100}%` }} />
                      </div>
                      {SPEEDS.map((s) => <Pick key={s} on={Math.abs(speed - s) < 1e-6} onClick={() => { setSpeed(s); setMenu(null); }}>{speedName(s)}</Pick>)}
                    </>
                  )}
                  {menu === 'sleep' && (
                    <>
                      <Back to="main">Sleep timer</Back>
                      <Pick on={!sleep.at && !sleep.end} onClick={() => setSleep(null)}>Off</Pick>
                      {SLEEP.map((m) => <Pick key={m} on={false} onClick={() => setSleep(m)}>{m} minutes</Pick>)}
                      {!live && <Pick on={sleep.end} onClick={() => setSleep('end')}>End of video</Pick>}
                    </>
                  )}
                  {menu === 'subs' && (
                    <>
                      <Back to="main">Subtitles/CC</Back>
                      {[{ lang: '', label: 'Off' }, ...subtitles].map((t) => <Pick key={t.id || 'off'} on={ccTrack ? ccTrack.id === t.id : !t.lang} onClick={() => { setCcLang(t.lang); setMenu(null); }}>{t.label}</Pick>)}
                      <button type="button" onClick={() => setMenu('cc')} className="w-full flex justify-between items-center px-4 h-10 mt-1 border-t border-white/15 hover:bg-white/10"><span>Options</span><Icon name="chevronRight" size={18} /></button>
                    </>
                  )}
                  {menu === 'cc' && (
                    <>
                      <Back to="subs">Caption options</Back>
                      {CC_OPTIONS.map(([key, label]) => <Row key={key} label={label} value={ccOptionLabel(key, ccStyle[key])} onClick={() => setMenu(`cc:${key}`)} />)}
                      <button type="button" onClick={() => setCcStyle(CC_DEFAULT)} className="w-full px-4 h-10 text-left hover:bg-white/10 border-t border-white/15 mt-1">Reset</button>
                    </>
                  )}
                  {ccOpt && (
                    <>
                      <Back to="cc">{ccOpt[1]}</Back>
                      {ccOpt[2].map(([val, name]) => <Pick key={String(val)} on={ccStyle[ccKey] === val} onClick={() => { setCcStyle((s) => ({ ...s, [ccKey]: val })); setMenu('cc'); }}>{name}</Pick>)}
                    </>
                  )}
                  {menu === 'quality' && (
                    <>
                      <Back to="main">Quality</Back>
                      {qualityItems.map((q) => <Pick key={q.key} on={q.on} onClick={q.pick}>{q.premium ? <span title="About twice the usual bitrate: sharper in fast or detailed scenes. Never chosen automatically.">{q.label}</span> : q.label}</Pick>)}
                    </>
                  )}
                </div>
              )}
            </div>
            {pipOk && !fs && <button type="button" onClick={togglePip} className="hidden sm:grid w-11 h-12 place-items-center" title="Picture-in-picture"><Icon name="pip" size={24} /></button>}
            {onTheater && !fs && <button type="button" onClick={() => document.dispatchEvent(new CustomEvent('tsu-miniplayer'))} className="hidden md:grid w-11 h-12 place-items-center" title="Miniplayer (i)"><Icon name="miniplayer" size={24} /></button>}
            {onTheater && !fs && <button type="button" onClick={onTheater} className="hidden md:grid w-11 h-12 place-items-center" title={theater ? 'Default view (t)' : 'Theater mode (t)'}><Icon name="theater" size={26} /></button>}
            <button type="button" onClick={toggleFs} className={`${big} grid place-items-center`} title="Full screen (f)" aria-label="Full screen"><Icon name={fs ? 'exitFull' : 'fullscreen'} size={28} /></button>
          </div>
        </div>
      </div>
    </div>
  );
}
