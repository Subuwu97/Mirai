import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import Icon from './Icons.jsx';
import { duration as fmt } from '../lib/format.js';

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const qualityLabel = (h) => `${h}p${h >= 2160 ? ' 4K' : h >= 1440 ? ' HD' : h >= 720 ? ' HD' : ''}`;

/**
 * HLS video player with YouTube-style controls and keyboard shortcuts
 * (k/space play, j/l ±10s, ←/→ ±5s, f fullscreen, m mute, t theater, c captions, 0–9 seek).
 * subtitles: [{ id, lang, label, url, default }] (WebVTT); the default track shows until the viewer picks captions themselves.
 * enhanced: [{ height, label, url }] "Enhanced bitrate" playlists. They aren't in the master playlist, so Auto (hls.js ABR)
 * never picks them; choosing one in the quality menu switches to that playlist at the same spot.
 * mini: compact controls for the corner mini player (onExpand / onClose). onVideo receives the <video> element.
 */
export default function Player({ src, poster, subtitles = [], enhanced = [], autoPlay = true, startAt = 0, live = false, onProgress, onEnded, onPlay, onNext, theater, onTheater, mini = false, onExpand, onClose, onVideo, className = '' }) {
  const wrap = useRef(null);
  const video = useRef(null);
  const hlsRef = useRef(null);
  const hideTimer = useRef();
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('tsu-vol') ?? 1));
  const [muted, setMuted] = useState(() => localStorage.getItem('tsu-muted') === '1');
  const [levels, setLevels] = useState([]);
  const [level, setLevel] = useState(-1);
  const [autoLevel, setAutoLevel] = useState(-1);
  const [speed, setSpeed] = useState(1);
  const [menu, setMenu] = useState(null); // null | 'main' | 'quality' | 'speed' | 'subs'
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
  const [showUi, setShowUi] = useState(true);
  const [fs, setFs] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [hover, setHover] = useState(null);
  const [flash, setFlash] = useState(null);
  const [error, setError] = useState(null);
  const [pip, setPip] = useState(false);
  const pipOk = typeof document !== 'undefined' && document.pictureInPictureEnabled && !live;

  useEffect(() => { onVideo?.(video.current); return () => onVideo?.(null); }, [onVideo]);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const on = () => setPip(true); const off = () => setPip(false);
    v.addEventListener('enterpictureinpicture', on); v.addEventListener('leavepictureinpicture', off);
    return () => { v.removeEventListener('enterpictureinpicture', on); v.removeEventListener('leavepictureinpicture', off); };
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

  useEffect(() => { const v = video.current; if (v) { v.volume = volume; v.muted = muted; } localStorage.setItem('tsu-vol', volume); localStorage.setItem('tsu-muted', muted ? '1' : '0'); }, [volume, muted]);
  useEffect(() => { if (video.current) video.current.playbackRate = speed; }, [speed]);
  // Exactly the chosen track shows. Chrome turns tracks on by itself while a source loads (and when tracks are
  // added), so the choice is applied again whenever the track list changes or the video's metadata arrives.
  useEffect(() => {
    const v = video.current;
    const tt = v?.textTracks;
    if (!tt) return undefined;
    const apply = () => {
      for (let i = 0; i < tt.length; i++) {
        const want = ccTrack && tt[i].id === `sub-${ccTrack.id}` ? 'showing' : 'disabled';
        if (tt[i].mode !== want) tt[i].mode = want;
      }
    };
    apply();
    tt.addEventListener('change', apply);
    tt.addEventListener('addtrack', apply);
    v.addEventListener('loadedmetadata', apply);
    return () => { tt.removeEventListener('change', apply); tt.removeEventListener('addtrack', apply); v.removeEventListener('loadedmetadata', apply); };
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

  // ---- UI visibility
  const poke = useCallback(() => {
    setShowUi(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => { if (!video.current?.paused) { setShowUi(false); setMenu(null); } }, 2600);
  }, []);

  const toggle = useCallback(() => {
    const v = video.current;
    if (!v) return;
    if (v.paused) { v.play().catch(() => {}); setFlash('play'); } else { v.pause(); setFlash('pause'); }
    setTimeout(() => setFlash(null), 500);
  }, []);
  const seekBy = useCallback((s) => { const v = video.current; if (v && !live) v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + s)); poke(); }, [live, poke]);
  const toggleFs = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen(); else wrap.current?.requestFullscreen?.();
  }, []);

  useEffect(() => {
    const on = () => setFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);

  useEffect(() => {
    const k = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
      const v = video.current;
      if (!v) return;
      const key = e.key.toLowerCase();
      // The mini player shares the page with other content: only k (play/pause), m (mute) and i (expand).
      if (mini) {
        if (key === 'k') toggle(); else if (key === 'm') setMuted((m) => !m); else if (key === 'i') onExpand?.();
        return;
      }
      if (key === 'k' || key === ' ') { e.preventDefault(); toggle(); poke(); }
      else if (key === 'j') seekBy(-10);
      else if (key === 'l') seekBy(10);
      else if (key === 'arrowleft') { e.preventDefault(); seekBy(-5); }
      else if (key === 'arrowright') { e.preventDefault(); seekBy(5); }
      else if (key === 'f') toggleFs();
      else if (key === 'm') setMuted((m) => !m);
      else if (key === 'c') toggleCc();
      else if (key === 't') onTheater?.();
      else if (key === 'arrowup' && document.activeElement === wrap.current) { e.preventDefault(); setVolume((x) => Math.min(1, x + 0.05)); }
      else if (key === 'arrowdown' && document.activeElement === wrap.current) { e.preventDefault(); setVolume((x) => Math.max(0, x - 0.05)); }
      else if (/^[0-9]$/.test(key) && v.duration && !live) v.currentTime = (Number(key) / 10) * v.duration;
      else if (key === 'n' && e.shiftKey) onNext?.();
      else if (key === 'i' && !live) document.dispatchEvent(new CustomEvent('tsu-miniplayer'));
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [toggle, seekBy, toggleFs, onTheater, onNext, poke, live, toggleCc, mini, onExpand, onClose]);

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

  const scrubAt = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  };

  return (
    <div ref={wrap} tabIndex={-1} onMouseMove={poke} onMouseLeave={() => !video.current?.paused && setShowUi(false)}
      className={`group/player relative bg-black overflow-hidden outline-none select-none ${showUi ? '' : 'cursor-none'} ${className}`}>
      <video ref={video} poster={poster} playsInline className="w-full h-full object-contain"
        onClick={toggle} onDoubleClick={mini ? onExpand : toggleFs}
        onPlay={() => { setPlaying(true); poke(); onPlay?.(); }}
        onPause={() => { setPlaying(false); setShowUi(true); report(true); }}
        onTimeUpdate={(e) => { setTime(e.currentTarget.currentTime); report(false); }}
        onDurationChange={(e) => setDur(e.currentTarget.duration)}
        onProgress={(e) => { const b = e.currentTarget.buffered; if (b.length) setBuffered(b.end(b.length - 1)); }}
        onWaiting={() => setWaiting(true)} onPlaying={() => setWaiting(false)} onCanPlay={() => setWaiting(false)}
        onEnded={() => { report(true); onEnded?.(); }}>
        {subtitles.map((t) => <track key={t.id} id={`sub-${t.id}`} kind="subtitles" srcLang={t.lang} label={t.label} src={t.url} default={t === ccTrack} />)}
      </video>

      {waiting && !error && <div className="absolute inset-0 grid place-items-center pointer-events-none"><div className="w-14 h-14 rounded-full border-4 border-white/30 border-t-white animate-spin" /></div>}
      {error && <div className="absolute inset-0 grid place-items-center text-white bg-black/70 text-lg px-6 text-center">{error}</div>}
      {flash && <div className="absolute inset-0 grid place-items-center pointer-events-none"><span className="w-16 h-16 rounded-full bg-black/50 grid place-items-center animate-ping [animation-iteration-count:1]"><Icon name={flash} size={36} className="text-white" /></span></div>}

      {pip && <div className="absolute inset-0 grid place-items-center bg-black text-white/80 text-sm text-center px-4">Playing in picture-in-picture<button type="button" onClick={togglePip} className="absolute bottom-4 px-3 h-8 rounded-full bg-white/15 hover:bg-white/25">Bring it back</button></div>}

      {mini ? (
        <div className={`absolute inset-0 transition-opacity duration-200 ${showUi || !playing ? 'opacity-100' : 'opacity-0'}`} onClick={(e) => e.target === e.currentTarget && toggle()}>
          <div className="absolute inset-0 bg-black/30 pointer-events-none" />
          <button type="button" onClick={onExpand} className="absolute left-2 top-2 w-9 h-9 grid place-items-center rounded-full text-white hover:bg-white/15" title="Expand (i)" aria-label="Expand"><Icon name="expand" size={22} /></button>
          <button type="button" onClick={onClose} className="absolute right-2 top-2 w-9 h-9 grid place-items-center rounded-full text-white hover:bg-white/15" title="Close" aria-label="Close mini player"><Icon name="close" size={24} /></button>
          <button type="button" onClick={toggle} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-14 h-14 grid place-items-center rounded-full text-white hover:bg-white/15" aria-label={playing ? 'Pause (k)' : 'Play (k)'}><Icon name={playing ? 'pause' : 'play'} size={40} /></button>
          {onNext && <button type="button" onClick={onNext} className="absolute left-1/2 top-1/2 translate-x-8 -translate-y-1/2 w-11 h-11 grid place-items-center rounded-full text-white hover:bg-white/15" aria-label="Next"><Icon name="next" size={28} /></button>}
          {pipOk && <button type="button" onClick={togglePip} className="absolute right-2 bottom-3 w-9 h-9 grid place-items-center rounded-full text-white hover:bg-white/15" title="Picture-in-picture" aria-label="Picture-in-picture"><Icon name="pip" size={20} /></button>}
          <span className="absolute left-3 bottom-3 text-white text-xs tabular-nums">{fmt(time)} / {fmt(dur)}</span>
        </div>
      ) : null}
      {mini && !live && <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/25 pointer-events-none"><div className="h-full bg-accent" style={{ width: `${pct}%` }} /></div>}

      {/* controls */}
      <div className={`absolute inset-x-0 bottom-0 transition-opacity duration-200 ${mini ? 'hidden' : ''} ${showUi || !playing ? 'opacity-100' : 'opacity-0'}`}>
        <div className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/80 to-transparent pointer-events-none" />
        <div className="relative px-3">
          {!live && (
            <div className="relative h-4 flex items-center cursor-pointer group/bar"
              onMouseMove={(e) => setHover({ x: scrubAt(e), left: e.clientX - e.currentTarget.getBoundingClientRect().left })}
              onMouseLeave={() => setHover(null)}
              onClick={(e) => { if (video.current && dur) video.current.currentTime = scrubAt(e) * dur; }}>
              <div className="relative w-full h-[3px] group-hover/bar:h-[5px] transition-all bg-white/25">
                <div className="absolute inset-y-0 left-0 bg-white/40" style={{ width: `${dur ? (buffered / dur) * 100 : 0}%` }} />
                {hover && <div className="absolute inset-y-0 left-0 bg-white/50" style={{ width: `${hover.x * 100}%` }} />}
                <div className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${pct}%` }} />
                <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-accent scale-0 group-hover/bar:scale-100 transition-transform" style={{ left: `${pct}%` }} />
              </div>
              {hover && <span className="absolute -top-8 -translate-x-1/2 rounded bg-black/80 text-white text-xs px-2 py-1" style={{ left: hover.left }}>{fmt(hover.x * dur)}</span>}
            </div>
          )}
          <div className="flex items-center gap-1 h-12 text-white">
            <button type="button" onClick={toggle} className="w-12 h-12 grid place-items-center" aria-label={playing ? 'Pause (k)' : 'Play (k)'} title={playing ? 'Pause (k)' : 'Play (k)'}><Icon name={playing ? 'pause' : 'play'} size={30} /></button>
            {onNext && <button type="button" onClick={onNext} className="w-10 h-12 grid place-items-center" title="Next (Shift+N)"><Icon name="next" size={28} /></button>}
            <div className="flex items-center group/vol">
              <button type="button" onClick={() => setMuted((m) => !m)} className="w-10 h-12 grid place-items-center" title="Mute (m)"><Icon name={muted || volume === 0 ? 'mute' : 'volume'} size={26} /></button>
              <input type="range" min={0} max={1} step={0.01} value={muted ? 0 : volume} aria-label="Volume"
                onChange={(e) => { setVolume(Number(e.target.value)); setMuted(Number(e.target.value) === 0); }}
                className="tsu-range w-0 opacity-0 group-hover/vol:w-16 group-hover/vol:opacity-100 focus:w-16 focus:opacity-100 transition-all duration-200" style={{ '--p': `${(muted ? 0 : volume) * 100}%` }} />
            </div>
            {live ? (
              <span className="ml-2 flex items-center gap-1.5 text-sm"><span className="w-2 h-2 rounded-full bg-live" />LIVE</span>
            ) : (
              <span className="ml-2 text-[13px] tabular-nums whitespace-nowrap">{fmt(time)} / {fmt(dur)}</span>
            )}
            <div className="flex-1" />
            {subtitles.length > 0 && (
              <button type="button" onClick={toggleCc} className="w-11 h-12 grid place-items-center relative" title={`Subtitles/closed captions (c)${ccTrack ? ` — ${ccTrack.label}` : ''}`} aria-pressed={!!ccTrack}>
                <Icon name="cc" size={26} />
                {ccTrack && <span className="absolute bottom-2.5 left-2.5 right-2.5 h-[3px] rounded bg-accent" />}
              </button>
            )}
            <div className="relative">
              <button type="button" onClick={() => setMenu(menu ? null : 'main')} className="w-11 h-12 grid place-items-center relative" title="Settings">
                <Icon name="settings" size={24} className={`transition-transform ${menu ? 'rotate-45' : ''}`} />
                {curH >= 720 && <span className="absolute top-2.5 right-1 bg-accent text-[8px] font-bold px-0.5 rounded-sm leading-3">{curH >= 2160 ? '4K' : 'HD'}</span>}
              </button>
              {menu && (
                <div className="absolute bottom-14 right-0 w-64 rounded-xl bg-[#1c1c1c]/95 py-2 text-sm shadow-xl max-h-80 overflow-y-auto">
                  {menu === 'main' && (
                    <>
                      <button type="button" onClick={() => setMenu('speed')} className="w-full flex justify-between px-4 h-10 items-center hover:bg-white/10"><span>Playback speed</span><span className="text-white/70">{speed === 1 ? 'Normal' : speed}</span></button>
                      {subtitles.length > 0 && <button type="button" onClick={() => setMenu('subs')} className="w-full flex justify-between px-4 h-10 items-center hover:bg-white/10"><span>Subtitles/CC ({subtitles.length})</span><span className="text-white/70 truncate ml-3">{ccTrack ? ccTrack.label : 'Off'}</span></button>}
                      {levels.length > 0 && <button type="button" onClick={() => setMenu('quality')} className="w-full flex justify-between px-4 h-10 items-center hover:bg-white/10"><span>Quality</span><span className="text-white/70 truncate ml-3">{qualityName}</span></button>}
                    </>
                  )}
                  {menu === 'speed' && SPEEDS.map((s) => (
                    <button key={s} type="button" onClick={() => { setSpeed(s); setMenu(null); }} className="w-full flex items-center gap-3 px-4 h-9 hover:bg-white/10">
                      <span className="w-5">{speed === s && <Icon name="check" size={18} />}</span>{s === 1 ? 'Normal' : s}
                    </button>
                  ))}
                  {menu === 'subs' && [{ lang: '', label: 'Off' }, ...subtitles].map((t) => (
                    <button key={t.id || 'off'} type="button" onClick={() => { setCcLang(t.lang); setMenu(null); }} className="w-full flex items-center gap-3 px-4 h-9 hover:bg-white/10">
                      <span className="w-5">{(ccTrack ? ccTrack.id === t.id : !t.lang) && <Icon name="check" size={18} />}</span><span className="truncate">{t.label}</span>
                    </button>
                  ))}
                  {menu === 'quality' && qualityItems.map((q) => (
                    <button key={q.key} type="button" onClick={q.pick} className="w-full flex items-center gap-3 px-4 h-9 hover:bg-white/10" title={q.premium ? 'About twice the usual bitrate: sharper in fast or detailed scenes. Never chosen automatically.' : undefined}>
                      <span className="w-5">{q.on && <Icon name="check" size={18} />}</span>{q.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {pipOk && !fs && <button type="button" onClick={togglePip} className="hidden sm:grid w-11 h-12 place-items-center" title="Picture-in-picture"><Icon name="pip" size={24} /></button>}
            {onTheater && !fs && <button type="button" onClick={() => document.dispatchEvent(new CustomEvent('tsu-miniplayer'))} className="hidden md:grid w-11 h-12 place-items-center" title="Miniplayer (i)"><Icon name="miniplayer" size={24} /></button>}
            {onTheater && !fs && <button type="button" onClick={onTheater} className="hidden md:grid w-11 h-12 place-items-center" title={theater ? 'Default view (t)' : 'Theater mode (t)'}><Icon name="theater" size={26} /></button>}
            <button type="button" onClick={toggleFs} className="w-11 h-12 grid place-items-center" title="Full screen (f)"><Icon name={fs ? 'exitFull' : 'fullscreen'} size={28} /></button>
          </div>
        </div>
      </div>
    </div>
  );
}
