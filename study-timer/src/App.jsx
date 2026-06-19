import { useState, useEffect, useRef, useCallback } from "react";
import { Play, Pause, RotateCcw, Settings, X, Volume2, VolumeX, Tag, TrendingUp, Keyboard } from "lucide-react";

// ---------- Constants ----------
const PRESETS = [
  { id: "deep", label: "Deep Work", work: 50, short: 10, long: 20 },
  { id: "pomo", label: "Pomodoro", work: 25, short: 5, long: 15 },
  { id: "quick", label: "Quick Review", work: 15, short: 5, long: 10 },
];

const SUBJECTS = ["DSA", "Gromit", "AWS / MLOps", "Reading", "Other"];
const SUBJECT_COLORS = {
  "DSA": "#D4A24C",
  "Gromit": "#7A9B7E",
  "AWS / MLOps": "#9B8BD4",
  "Reading": "#C77B5C",
  "Other": "#8A93A6",
};

const SESSIONS_BEFORE_LONG_BREAK = 4;

const BREAK_QUOTES = [
  "Rest is part of the work, not a break from it.",
  "Small steps, repeated daily, beat big efforts done rarely.",
  "Your focus is a muscle — this break is how it grows.",
  "Stand up, stretch, look away from the screen for a moment.",
  "Progress isn't always visible in the moment. Trust the process.",
  "A clear mind comes back sharper. Let it breathe.",
  "You showed up for this session. That's the whole game.",
  "Hydrate. Stretch. Breathe. Then go again.",
];

function pickQuote(seed) {
  return BREAK_QUOTES[seed % BREAK_QUOTES.length];
}

function pad(n) {
  return n.toString().padStart(2, "0");
}
function fmt(totalSeconds) {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${pad(m)}:${pad(s)}`;
}
function todayKey() {
  return new Date().toISOString().slice(0, 10);
}
function last7Days() {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

// Simple WebAudio chime so we don't need external assets
function playChime(kind) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const now = ctx.currentTime;
    const notes = kind === "work-end" ? [523.25, 659.25, 783.99] : [392.0, 523.25];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = now + i * 0.14;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.55);
    });
    setTimeout(() => ctx.close(), 1200);
  } catch (e) {
    // audio not available, fail silently
  }
}

// Ambient noise generator (rain / white-noise style bed) using WebAudio, no external files needed
const AMBIENT_TYPES = {
  rain: { label: "Rain", filterFreq: 1000, filterQ: 0.7, gain: 0.05 },
  white: { label: "White noise", filterFreq: 8000, filterQ: 0.3, gain: 0.035 },
  brown: { label: "Low hum", filterFreq: 300, filterQ: 0.5, gain: 0.09 },
};

function createAmbientEngine() {
  let ctx = null;
  let source = null;
  let filter = null;
  let gainNode = null;

  function start(type) {
    stop();
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const bufferSize = 2 * ctx.sampleRate;
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let lastOut = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        // brownian-ish smoothing gives a softer, more natural noise bed
        lastOut = (lastOut + 0.02 * white) / 1.02;
        data[i] = lastOut * 3.5;
      }
      source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      filter = ctx.createBiquadFilter();
      const cfg = AMBIENT_TYPES[type] || AMBIENT_TYPES.rain;
      filter.type = "lowpass";
      filter.frequency.value = cfg.filterFreq;
      filter.Q.value = cfg.filterQ;

      gainNode = ctx.createGain();
      gainNode.gain.value = 0;

      source.connect(filter);
      filter.connect(gainNode);
      gainNode.connect(ctx.destination);
      source.start();
      gainNode.gain.linearRampToValueAtTime(cfg.gain, ctx.currentTime + 0.8);
    } catch (e) {
      // ambient audio unavailable, fail silently
    }
  }

  function stop() {
    try {
      if (gainNode && ctx) {
        gainNode.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.4);
      }
      setTimeout(() => {
        if (source) {
          try {
            source.stop();
          } catch (e) {}
        }
        if (ctx) ctx.close();
        ctx = null;
        source = null;
        filter = null;
        gainNode = null;
      }, 450);
    } catch (e) {
      // ignore
    }
  }

  return { start, stop };
}

const STORAGE_KEY = "study-timer-state-v1";

export default function StudyTimer() {
  // ----- persisted state -----
  const [presetId, setPresetId] = useState("pomo");
  const preset = PRESETS.find((p) => p.id === presetId) || PRESETS[1];

  const [customWork, setCustomWork] = useState(preset.work);
  const [customShort, setCustomShort] = useState(preset.short);
  const [customLong, setCustomLong] = useState(preset.long);

  const [mode, setMode] = useState("work"); // work | short | long
  const [secondsLeft, setSecondsLeft] = useState(preset.work * 60);
  const [isRunning, setIsRunning] = useState(false);
  const [sessionCount, setSessionCount] = useState(0); // completed work sessions today (this load)
  const [autoCycle, setAutoCycle] = useState(true);
  const [soundOn, setSoundOn] = useState(true);
  const [darkMode, setDarkMode] = useState(true);

  const [subject, setSubject] = useState("DSA");
  const [log, setLog] = useState([]); // {date, subject, minutes, type}
  const [distractions, setDistractions] = useState([]);
  const [distractionInput, setDistractionInput] = useState("");
  const [showDistractionBox, setShowDistractionBox] = useState(false);

  const [showSettings, setShowSettings] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);

  const [ambientType, setAmbientType] = useState("off"); // off | rain | white | brown
  const ambientEngineRef = useRef(null);
  const breakQuoteIndexRef = useRef(0);

  const [loaded, setLoaded] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [hasSavedOnce, setHasSavedOnce] = useState(false);

  // ----- load persisted state on mount -----
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        if (data.presetId) setPresetId(data.presetId);
        if (data.customWork) setCustomWork(data.customWork);
        if (data.customShort) setCustomShort(data.customShort);
        if (data.customLong) setCustomLong(data.customLong);
        if (typeof data.autoCycle === "boolean") setAutoCycle(data.autoCycle);
        if (typeof data.soundOn === "boolean") setSoundOn(data.soundOn);
        if (typeof data.darkMode === "boolean") setDarkMode(data.darkMode);
        if (data.ambientType) setAmbientType(data.ambientType);
        if (data.subject) setSubject(data.subject);
        if (Array.isArray(data.log)) setLog(data.log);
        if (Array.isArray(data.distractions)) setDistractions(data.distractions);
        if (typeof data.sessionCount === "number") setSessionCount(data.sessionCount);
        // Don't restore mode/secondsLeft/isRunning — always start fresh on a paused work session
        setSecondsLeft((data.customWork || preset.work) * 60);
      }
    } catch (e) {
      // no saved state yet, or invalid JSON — start fresh
    }
    setLoaded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ----- save persisted state whenever it changes -----
  const saveTimeoutRef = useRef(null);
  useEffect(() => {
    if (!loaded) return; // don't save until initial load completes

    const data = {
      presetId,
      customWork,
      customShort,
      customLong,
      autoCycle,
      soundOn,
      darkMode,
      ambientType,
      subject,
      log,
      distractions,
      sessionCount,
    };

    // debounce so rapid changes (e.g. typing in settings) don't fire a save per keystroke
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
        setSaveError(false);
      } catch (e) {
        setSaveError(true);
      }
      setHasSavedOnce(true);
    }, 400);

    return () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    };
  }, [loaded, presetId, customWork, customShort, customLong, autoCycle, soundOn, darkMode, ambientType, subject, log, distractions, sessionCount]);

  const intervalRef = useRef(null);
  const totalForMode = mode === "work" ? customWork * 60 : mode === "short" ? customShort * 60 : customLong * 60;

  // ----- ambient sound control -----
  useEffect(() => {
    if (!ambientEngineRef.current) ambientEngineRef.current = createAmbientEngine();
    const engine = ambientEngineRef.current;
    if (isRunning && ambientType !== "off") {
      engine.start(ambientType);
    } else {
      engine.stop();
    }
    return () => {
      if (!isRunning) engine.stop();
    };
  }, [isRunning, ambientType]);

  // stop ambient sound on unmount
  useEffect(() => {
    return () => {
      if (ambientEngineRef.current) ambientEngineRef.current.stop();
    };
  }, []);

  // pick a new break quote each time we enter a break mode
  useEffect(() => {
    if (mode !== "work") {
      breakQuoteIndexRef.current += 1;
    }
  }, [mode]);

  // ----- tab title -----
  useEffect(() => {
    const label = mode === "work" ? "Focus" : mode === "long" ? "Long Break" : "Break";
    document.title = isRunning ? `${fmt(secondsLeft)} · ${label}` : "Study Timer";
    return () => {
      document.title = "Study Timer";
    };
  }, [secondsLeft, isRunning, mode]);

  // ----- ticking -----
  useEffect(() => {
    if (isRunning) {
      intervalRef.current = setInterval(() => {
        setSecondsLeft((s) => {
          if (s <= 1) {
            handleSessionComplete();
            return 0;
          }
          return s - 1;
        });
      }, 1000);
    } else {
      clearInterval(intervalRef.current);
    }
    return () => clearInterval(intervalRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRunning]);

  const handleSessionComplete = useCallback(() => {
    setIsRunning(false);
    if (soundOn) playChime(mode === "work" ? "work-end" : "break-end");

    // log completed session
    setLog((prev) => [
      ...prev,
      {
        date: todayKey(),
        subject: mode === "work" ? subject : "Break",
        minutes: mode === "work" ? customWork : mode === "long" ? customLong : customShort,
        type: mode,
        ts: Date.now(),
      },
    ]);

    if (mode === "work") {
      const newCount = sessionCount + 1;
      setSessionCount(newCount);
      const nextIsLong = newCount % SESSIONS_BEFORE_LONG_BREAK === 0;
      const nextMode = nextIsLong ? "long" : "short";
      setMode(nextMode);
      setSecondsLeft((nextIsLong ? customLong : customShort) * 60);
      if (autoCycle) setTimeout(() => setIsRunning(true), 600);
    } else {
      setMode("work");
      setSecondsLeft(customWork * 60);
      if (autoCycle) setTimeout(() => setIsRunning(true), 600);
    }
  }, [mode, soundOn, subject, customWork, customShort, customLong, sessionCount, autoCycle]);

  // ----- controls -----
  const toggleRun = () => setIsRunning((r) => !r);
  const reset = () => {
    setIsRunning(false);
    setSecondsLeft(totalForMode);
  };
  const switchPreset = (id) => {
    const p = PRESETS.find((x) => x.id === id);
    setPresetId(id);
    setCustomWork(p.work);
    setCustomShort(p.short);
    setCustomLong(p.long);
    setMode("work");
    setSecondsLeft(p.work * 60);
    setIsRunning(false);
  };
  const skip = () => {
    setSecondsLeft(0);
    handleSessionComplete();
  };

  // ----- keyboard shortcuts -----
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      if (e.code === "Space") {
        e.preventDefault();
        toggleRun();
      } else if (e.key.toLowerCase() === "r") {
        reset();
      } else if (e.key.toLowerCase() === "s") {
        setShowSettings((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalForMode]);

  const addDistraction = () => {
    if (!distractionInput.trim()) return;
    setDistractions((prev) => [...prev, { text: distractionInput.trim(), ts: Date.now() }]);
    setDistractionInput("");
  };

  // ----- derived stats -----
  const todayLogs = log.filter((l) => l.date === todayKey() && l.type === "work");
  const todayMinutes = todayLogs.reduce((a, b) => a + b.minutes, 0);
  const subjectTotals = {};
  todayLogs.forEach((l) => {
    subjectTotals[l.subject] = (subjectTotals[l.subject] || 0) + l.minutes;
  });
  const days = last7Days();
  const dayTotals = days.map((d) => {
    const mins = log.filter((l) => l.date === d && l.type === "work").reduce((a, b) => a + b.minutes, 0);
    return { date: d, minutes: mins };
  });
  const maxDayMin = Math.max(1, ...dayTotals.map((d) => d.minutes));

  // ----- ring geometry -----
  const R = 130;
  const CIRC = 2 * Math.PI * R;
  const progress = totalForMode > 0 ? 1 - secondsLeft / totalForMode : 0;
  const dashOffset = CIRC * (1 - progress);
  const isAlmostDone = secondsLeft <= 10 && secondsLeft > 0 && isRunning;

  const modeColor = mode === "work" ? "var(--accent)" : mode === "long" ? "var(--sage-deep)" : "var(--sage)";
  const modeLabel = mode === "work" ? "Focus" : mode === "long" ? "Long Break" : "Break";

  return (
    <div className={`st-root ${darkMode ? "dark" : "light"}`} style={{ "--ring-color": modeColor }}>
      <style>{CSS}</style>

      <div className="st-shell">
        {/* Header */}
        <div className="st-header">
          <div className="st-brand">
            <span className="st-brand-mark">⏱</span>
            <span className="st-brand-text">study timer</span>
          </div>
          <div className="st-header-actions">
            <button className="st-icon-btn" title="Keyboard shortcuts (?)" onClick={() => setShowShortcuts(true)}>
              <Keyboard size={17} />
            </button>
            <button className="st-icon-btn" title="Toggle sound" onClick={() => setSoundOn((s) => !s)}>
              {soundOn ? <Volume2 size={17} /> : <VolumeX size={17} />}
            </button>
            <button className="st-icon-btn" title="Stats" onClick={() => setShowStats(true)}>
              <TrendingUp size={17} />
            </button>
            <button className="st-icon-btn" title="Settings" onClick={() => setShowSettings(true)}>
              <Settings size={17} />
            </button>
          </div>
        </div>

        {/* Preset selector */}
        <div className="st-presets">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              className={`st-preset-btn ${presetId === p.id ? "active" : ""}`}
              onClick={() => switchPreset(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Subject tag selector */}
        <div className="st-subjects">
          <Tag size={13} className="st-subjects-icon" />
          {SUBJECTS.map((s) => (
            <button
              key={s}
              className={`st-subject-chip ${subject === s ? "active" : ""}`}
              style={subject === s ? { background: SUBJECT_COLORS[s], borderColor: SUBJECT_COLORS[s] } : {}}
              onClick={() => setSubject(s)}
            >
              {s}
            </button>
          ))}
        </div>

        {/* Main ring */}
        <div className="st-ring-wrap">
          <svg width="300" height="300" viewBox="0 0 300 300" className={isAlmostDone ? "pulse" : ""}>
            <circle cx="150" cy="150" r={R} className="st-ring-track" />
            <circle
              cx="150"
              cy="150"
              r={R}
              className="st-ring-progress"
              strokeDasharray={CIRC}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 150 150)"
            />
          </svg>
          <div className="st-ring-center">
            <div className="st-mode-label">{modeLabel}</div>
            <div className="st-time">{fmt(secondsLeft)}</div>
            {mode === "work" ? (
              <div className="st-session-count">
                Session {sessionCount % SESSIONS_BEFORE_LONG_BREAK === 0 && sessionCount > 0 ? SESSIONS_BEFORE_LONG_BREAK : (sessionCount % SESSIONS_BEFORE_LONG_BREAK) + 1} of {SESSIONS_BEFORE_LONG_BREAK}
              </div>
            ) : (
              <div className="st-break-quote">{pickQuote(breakQuoteIndexRef.current)}</div>
            )}
          </div>
        </div>

        {/* Controls */}
        <div className="st-controls">
          <button className="st-ctrl-secondary" onClick={reset} title="Reset (r)">
            <RotateCcw size={18} />
          </button>
          <button className="st-ctrl-primary" onClick={toggleRun} title="Start/Pause (space)">
            {isRunning ? <Pause size={26} /> : <Play size={26} />}
          </button>
          <button className="st-ctrl-secondary" onClick={skip} title="Skip to next">
            Skip
          </button>
        </div>

        {/* Auto-cycle toggle */}
        <label className="st-autocycle">
          <input type="checkbox" checked={autoCycle} onChange={(e) => setAutoCycle(e.target.checked)} />
          Auto-start next session
        </label>

        {/* Ambient sound */}
        <div className="st-ambient-row">
          <span className="st-ambient-label">Ambient sound</span>
          <div className="st-ambient-options">
            {["off", "rain", "white", "brown"].map((t) => (
              <button
                key={t}
                className={`st-ambient-chip ${ambientType === t ? "active" : ""}`}
                onClick={() => setAmbientType(t)}
              >
                {t === "off" ? "Off" : AMBIENT_TYPES[t].label}
              </button>
            ))}
          </div>
        </div>

        {/* Distraction log */}
        <div className="st-distraction-section">
          {!showDistractionBox ? (
            <button className="st-text-btn" onClick={() => setShowDistractionBox(true)}>
              + Log a distraction
            </button>
          ) : (
            <div className="st-distraction-input-row">
              <input
                autoFocus
                className="st-input"
                placeholder="What pulled your focus?"
                value={distractionInput}
                onChange={(e) => setDistractionInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") addDistraction();
                  if (e.key === "Escape") setShowDistractionBox(false);
                }}
              />
              <button className="st-text-btn" onClick={addDistraction}>
                Add
              </button>
              <button className="st-icon-btn" onClick={() => setShowDistractionBox(false)}>
                <X size={15} />
              </button>
            </div>
          )}
          {distractions.length > 0 && (
            <div className="st-distraction-list">
              {distractions.slice(-3).reverse().map((d, i) => (
                <div key={d.ts} className="st-distraction-item">
                  {d.text}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Today summary strip */}
        <div className="st-today-strip">
          <span>
            <strong>{todayMinutes}</strong> min focused today
          </span>
          <span className="st-dot">·</span>
          <span>
            <strong>{todayLogs.length}</strong> sessions
          </span>
          {hasSavedOnce && (
            <>
              <span className="st-dot">·</span>
              <span className={saveError ? "st-save-status error" : "st-save-status"}>
                {saveError ? "save failed" : "saved"}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Settings modal */}
      {showSettings && (
        <div className="st-modal-overlay" onClick={() => setShowSettings(false)}>
          <div className="st-modal" onClick={(e) => e.stopPropagation()}>
            <div className="st-modal-header">
              <h3>Settings</h3>
              <button className="st-icon-btn" onClick={() => setShowSettings(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="st-field">
              <label>Focus duration (min)</label>
              <input
                type="number"
                min="1"
                max="180"
                className="st-input"
                value={customWork}
                onChange={(e) => setCustomWork(Math.max(1, +e.target.value || 1))}
              />
            </div>
            <div className="st-field">
              <label>Short break (min)</label>
              <input
                type="number"
                min="1"
                max="60"
                className="st-input"
                value={customShort}
                onChange={(e) => setCustomShort(Math.max(1, +e.target.value || 1))}
              />
            </div>
            <div className="st-field">
              <label>Long break (min)</label>
              <input
                type="number"
                min="1"
                max="90"
                className="st-input"
                value={customLong}
                onChange={(e) => setCustomLong(Math.max(1, +e.target.value || 1))}
              />
            </div>

            <button
              className="st-apply-btn"
              onClick={() => {
                setMode("work");
                setSecondsLeft(customWork * 60);
                setIsRunning(false);
                setShowSettings(false);
              }}
            >
              Apply & restart timer
            </button>

            <div className="st-field-row">
              <label className="st-toggle-row">
                <input type="checkbox" checked={darkMode} onChange={(e) => setDarkMode(e.target.checked)} />
                Dark mode
              </label>
              <label className="st-toggle-row">
                <input type="checkbox" checked={soundOn} onChange={(e) => setSoundOn(e.target.checked)} />
                Sound alerts
              </label>
            </div>

            <p className="st-modal-note">
              Your stats, log, and preferences are saved automatically and will still be here next time you open this timer.
            </p>

            <button
              className="st-danger-btn"
              onClick={() => {
                if (window.confirm("Clear all saved study data? This can't be undone.")) {
                  setLog([]);
                  setDistractions([]);
                  setSessionCount(0);
                }
              }}
            >
              Clear my saved data
            </button>
          </div>
        </div>
      )}

      {/* Stats modal */}
      {showStats && (
        <div className="st-modal-overlay" onClick={() => setShowStats(false)}>
          <div className="st-modal" onClick={(e) => e.stopPropagation()}>
            <div className="st-modal-header">
              <h3>Stats</h3>
              <button className="st-icon-btn" onClick={() => setShowStats(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="st-stats-block">
              <div className="st-stats-label">Today by subject</div>
              {Object.keys(subjectTotals).length === 0 && <div className="st-empty">No sessions logged yet today.</div>}
              {Object.entries(subjectTotals).map(([s, m]) => (
                <div key={s} className="st-subject-bar-row">
                  <span className="st-subject-bar-label">{s}</span>
                  <div className="st-subject-bar-track">
                    <div
                      className="st-subject-bar-fill"
                      style={{
                        width: `${Math.min(100, (m / Math.max(1, todayMinutes)) * 100)}%`,
                        background: SUBJECT_COLORS[s] || "var(--accent)",
                      }}
                    />
                  </div>
                  <span className="st-subject-bar-min">{m}m</span>
                </div>
              ))}
            </div>

            <div className="st-stats-block">
              <div className="st-stats-label">Last 7 days</div>
              <div className="st-heatmap-row">
                {dayTotals.map((d) => (
                  <div key={d.date} className="st-heatmap-cell-wrap" title={`${d.date}: ${d.minutes} min`}>
                    <div
                      className="st-heatmap-cell"
                      style={{
                        opacity: d.minutes === 0 ? 0.12 : 0.25 + 0.75 * (d.minutes / maxDayMin),
                      }}
                    />
                    <span className="st-heatmap-day-label">
                      {new Date(d.date).toLocaleDateString(undefined, { weekday: "short" })[0]}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {distractions.length > 0 && (
              <div className="st-stats-block">
                <div className="st-stats-label">Distractions logged ({distractions.length})</div>
                <div className="st-distraction-list">
                  {distractions
                    .slice()
                    .reverse()
                    .map((d) => (
                      <div key={d.ts} className="st-distraction-item">
                        {d.text}
                      </div>
                    ))}
                </div>
              </div>
            )}

            <button
              className="st-export-btn"
              onClick={() => {
                const rows = [["date", "subject", "type", "minutes"]];
                log.forEach((l) => rows.push([l.date, l.subject, l.type, l.minutes]));
                const csv = rows.map((r) => r.join(",")).join("\n");
                const blob = new Blob([csv], { type: "text/csv" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = "study-timer-log.csv";
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              Export log as CSV
            </button>
          </div>
        </div>
      )}

      {/* Shortcuts modal */}
      {showShortcuts && (
        <div className="st-modal-overlay" onClick={() => setShowShortcuts(false)}>
          <div className="st-modal" onClick={(e) => e.stopPropagation()}>
            <div className="st-modal-header">
              <h3>Keyboard shortcuts</h3>
              <button className="st-icon-btn" onClick={() => setShowShortcuts(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="st-shortcut-row">
              <kbd>Space</kbd>
              <span>Start / pause</span>
            </div>
            <div className="st-shortcut-row">
              <kbd>R</kbd>
              <span>Reset current session</span>
            </div>
            <div className="st-shortcut-row">
              <kbd>S</kbd>
              <span>Open settings</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const CSS = `
.st-root {
  --ink: #14171F;
  --ink-soft: #1B1F2A;
  --parchment: #EDE8DD;
  --parchment-dim: #B8B2A3;
  --accent: #D4A24C;
  --accent-soft: #D4A24C33;
  --sage: #7A9B7E;
  --sage-deep: #5C8261;
  --slate: #5C6370;
  --line: #2A2F3C;
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
  min-height: 100vh;
  display: flex;
  justify-content: center;
  padding: 32px 16px 48px;
  background: var(--ink);
  color: var(--parchment);
  box-sizing: border-box;
}
.st-root.light {
  --ink: #F4F1EA;
  --ink-soft: #ffffff;
  --parchment: #1B1F2A;
  --parchment-dim: #6B6456;
  --line: #DAD4C4;
  background: var(--ink);
  color: var(--parchment);
}
.st-root * { box-sizing: border-box; }
.st-shell { width: 100%; max-width: 420px; }

.st-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 28px; }
.st-brand { display: flex; align-items: center; gap: 8px; }
.st-brand-mark { font-size: 18px; color: var(--accent); }
.st-brand-text { font-size: 13px; letter-spacing: 0.08em; text-transform: lowercase; color: var(--parchment-dim); }
.st-header-actions { display: flex; gap: 4px; }
.st-icon-btn {
  background: transparent; border: none; color: var(--parchment-dim);
  width: 32px; height: 32px; border-radius: 8px; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background 0.15s, color 0.15s;
}
.st-icon-btn:hover { background: var(--ink-soft); color: var(--parchment); }
.st-icon-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.st-presets { display: flex; gap: 6px; margin-bottom: 14px; }
.st-preset-btn {
  flex: 1; padding: 9px 8px; border-radius: 10px; border: 1px solid var(--line);
  background: transparent; color: var(--parchment-dim); font-size: 12.5px; cursor: pointer;
  font-weight: 500; transition: all 0.15s;
}
.st-preset-btn:hover { border-color: var(--accent); color: var(--parchment); }
.st-preset-btn.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
.st-preset-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.st-subjects { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 28px; }
.st-subjects-icon { color: var(--parchment-dim); margin-right: 2px; }
.st-subject-chip {
  padding: 5px 11px; border-radius: 100px; border: 1px solid var(--line);
  background: transparent; color: var(--parchment-dim); font-size: 11.5px; cursor: pointer;
  transition: all 0.15s;
}
.st-subject-chip:hover { color: var(--parchment); }
.st-subject-chip.active { color: var(--ink); font-weight: 600; }
.st-subject-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.st-ring-wrap { position: relative; width: 300px; margin: 0 auto 28px; }
.st-ring-wrap svg { width: 300px; height: 300px; display: block; flex-shrink: 0; }
.st-ring-wrap svg.pulse { animation: pulse-ring 1s ease-in-out infinite; }
@keyframes pulse-ring { 0%, 100% { opacity: 1; } 50% { opacity: 0.7; } }
.st-ring-track { fill: none; stroke: var(--line); stroke-width: 10; }
.st-ring-progress {
  fill: none; stroke: var(--ring-color); stroke-width: 10; stroke-linecap: round;
  transition: stroke-dashoffset 1s linear, stroke 0.4s ease;
}
.st-ring-center {
  position: absolute; top: 0; left: 0; width: 300px; height: 300px;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
}
.st-mode-label {
  font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase;
  color: var(--ring-color); font-weight: 600; margin-bottom: 6px;
}
.st-time {
  font-family: 'JetBrains Mono', 'IBM Plex Mono', monospace;
  font-size: 52px; font-weight: 500; letter-spacing: 0.02em; line-height: 1;
}
.st-session-count { font-size: 12px; color: var(--parchment-dim); margin-top: 8px; }

.st-controls { display: flex; align-items: center; justify-content: center; gap: 16px; margin-bottom: 16px; }
.st-ctrl-primary {
  width: 64px; height: 64px; border-radius: 50%; border: none;
  background: var(--accent); color: var(--ink); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: transform 0.15s, opacity 0.15s;
}
.st-ctrl-primary:hover { transform: scale(1.04); }
.st-ctrl-primary:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
.st-ctrl-secondary {
  min-width: 44px; height: 44px; padding: 0 14px; border-radius: 100px; border: 1px solid var(--line);
  background: transparent; color: var(--parchment-dim); cursor: pointer; font-size: 12.5px; font-weight: 500;
  display: flex; align-items: center; justify-content: center; gap: 6px;
  transition: all 0.15s;
}
.st-ctrl-secondary:hover { color: var(--parchment); border-color: var(--parchment-dim); }
.st-ctrl-secondary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.st-autocycle {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  font-size: 12.5px; color: var(--parchment-dim); margin-bottom: 16px; cursor: pointer;
}
.st-autocycle input { accent-color: var(--accent); cursor: pointer; }

.st-ambient-row {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
  margin-bottom: 24px; padding: 10px 12px; background: var(--ink-soft); border-radius: 10px;
  border: 1px solid var(--line);
}
.st-ambient-label { font-size: 12px; color: var(--parchment-dim); }
.st-ambient-options { display: flex; gap: 5px; }
.st-ambient-chip {
  padding: 4px 10px; border-radius: 100px; border: 1px solid var(--line); background: transparent;
  color: var(--parchment-dim); font-size: 11px; cursor: pointer; transition: all 0.15s;
}
.st-ambient-chip:hover { color: var(--parchment); }
.st-ambient-chip.active { background: var(--accent); border-color: var(--accent); color: var(--ink); font-weight: 600; }
.st-ambient-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.st-break-quote {
  font-size: 12px; color: var(--parchment-dim); text-align: center; line-height: 1.5;
  margin-top: 8px; padding: 0 28px; font-style: italic;
}

.st-distraction-section { margin-bottom: 20px; min-height: 28px; }
.st-text-btn {
  background: transparent; border: none; color: var(--parchment-dim); font-size: 12.5px;
  cursor: pointer; text-decoration: underline; text-decoration-color: var(--line); padding: 4px 0;
}
.st-text-btn:hover { color: var(--accent); }
.st-distraction-input-row { display: flex; gap: 6px; align-items: center; }
.st-input {
  flex: 1; background: var(--ink-soft); border: 1px solid var(--line); color: var(--parchment);
  border-radius: 8px; padding: 8px 10px; font-size: 13px; font-family: inherit;
}
.st-input:focus { outline: none; border-color: var(--accent); }
.st-distraction-list { margin-top: 8px; display: flex; flex-direction: column; gap: 4px; }
.st-distraction-item {
  font-size: 12px; color: var(--parchment-dim); padding: 6px 10px; background: var(--ink-soft);
  border-radius: 6px; border-left: 2px solid var(--slate);
}

.st-today-strip {
  display: flex; align-items: center; justify-content: center; gap: 10px;
  font-size: 12.5px; color: var(--parchment-dim); padding-top: 16px; border-top: 1px solid var(--line);
}
.st-today-strip strong { color: var(--parchment); font-weight: 600; }
.st-dot { opacity: 0.4; }
.st-save-status { font-size: 11px; opacity: 0.6; }
.st-save-status.error { color: #C77B5C; opacity: 1; }

.st-modal-overlay {
  position: fixed; inset: 0; background: rgba(0,0,0,0.5); backdrop-filter: blur(2px);
  display: flex; align-items: center; justify-content: center; z-index: 50; padding: 16px;
}
.st-modal {
  background: var(--ink-soft); border: 1px solid var(--line); border-radius: 16px;
  padding: 24px; width: 100%; max-width: 380px; max-height: 85vh; overflow-y: auto;
}
.st-modal-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 18px; }
.st-modal-header h3 { margin: 0; font-size: 16px; font-weight: 600; }

.st-field { margin-bottom: 14px; }
.st-field label { display: block; font-size: 12px; color: var(--parchment-dim); margin-bottom: 6px; }
.st-field .st-input { width: 100%; }
.st-field-row { display: flex; flex-direction: column; gap: 10px; margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--line); }
.st-toggle-row { display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; }
.st-toggle-row input { accent-color: var(--accent); cursor: pointer; }

.st-apply-btn {
  width: 100%; padding: 11px; border-radius: 10px; border: none; background: var(--accent);
  color: var(--ink); font-weight: 600; font-size: 13px; cursor: pointer; margin-top: 4px;
}
.st-apply-btn:hover { opacity: 0.92; }
.st-modal-note { font-size: 11px; color: var(--parchment-dim); margin-top: 14px; line-height: 1.5; }
.st-danger-btn {
  width: 100%; padding: 9px; border-radius: 10px; border: 1px solid var(--line); background: transparent;
  color: #C77B5C; font-size: 12px; cursor: pointer; margin-top: 10px;
}
.st-danger-btn:hover { border-color: #C77B5C; background: #C77B5C18; }

.st-stats-block { margin-bottom: 20px; }
.st-stats-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--parchment-dim); margin-bottom: 10px; }
.st-empty { font-size: 12.5px; color: var(--parchment-dim); font-style: italic; }
.st-subject-bar-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.st-subject-bar-label { font-size: 12px; width: 90px; flex-shrink: 0; color: var(--parchment-dim); }
.st-subject-bar-track { flex: 1; height: 8px; background: var(--line); border-radius: 100px; overflow: hidden; }
.st-subject-bar-fill { height: 100%; border-radius: 100px; transition: width 0.3s; }
.st-subject-bar-min { font-size: 11px; color: var(--parchment-dim); width: 32px; text-align: right; }

.st-heatmap-row { display: flex; gap: 8px; justify-content: space-between; }
.st-heatmap-cell-wrap { display: flex; flex-direction: column; align-items: center; gap: 6px; }
.st-heatmap-cell { width: 28px; height: 28px; border-radius: 6px; background: var(--accent); }
.st-heatmap-day-label { font-size: 10px; color: var(--parchment-dim); }

.st-export-btn {
  width: 100%; padding: 10px; border-radius: 10px; border: 1px solid var(--line); background: transparent;
  color: var(--parchment); font-size: 12.5px; cursor: pointer; margin-top: 4px;
}
.st-export-btn:hover { border-color: var(--accent); color: var(--accent); }

.st-shortcut-row { display: flex; align-items: center; gap: 12px; padding: 8px 0; font-size: 13px; }
.st-shortcut-row kbd {
  background: var(--ink); border: 1px solid var(--line); border-radius: 6px; padding: 3px 9px;
  font-family: 'JetBrains Mono', monospace; font-size: 11px; min-width: 50px; text-align: center;
}

@media (max-width: 380px) {
  .st-time { font-size: 42px; }
  .st-ring-wrap { width: 260px; }
  .st-ring-center { width: 260px; height: 260px; }
}

@media (prefers-reduced-motion: reduce) {
  .st-ring-wrap svg.pulse { animation: none; }
  .st-ring-progress { transition: none; }
}
`;
