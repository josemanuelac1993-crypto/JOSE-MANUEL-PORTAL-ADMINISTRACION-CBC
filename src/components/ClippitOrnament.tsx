import React, { useState, useEffect, useRef } from 'react';

/**
 * Purely decorative Windows 97 Clippit paperclip ornament.
 * No labels, no assistant UI, no drawer — blinks naturally and on click.
 */
export const ClippitOrnament: React.FC = () => {
  const [isBlinking, setIsBlinking] = useState(false);
  const [isWiggling, setIsWiggling] = useState(false);
  const timersRef = useRef<number[]>([]);

  const clearPendingTimers = () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  };

  useEffect(() => {
    let cancelled = false;
    let idleTimeout: number;

    const scheduleIdleBlink = () => {
      const nextDelay = 3600 + Math.floor(Math.random() * 2800);
      idleTimeout = window.setTimeout(() => {
        if (cancelled) return;
        setIsBlinking(true);
        const openId = window.setTimeout(() => {
          if (!cancelled) {
            setIsBlinking(false);
            scheduleIdleBlink();
          }
        }, 170);
        timersRef.current.push(openId);
      }, nextDelay);
    };

    scheduleIdleBlink();
    return () => {
      cancelled = true;
      window.clearTimeout(idleTimeout);
      clearPendingTimers();
    };
  }, []);

  const handleClick = () => {
    clearPendingTimers();
    setIsBlinking(true);
    setIsWiggling(true);

    const t1 = window.setTimeout(() => setIsBlinking(false), 150);
    const t2 = window.setTimeout(() => setIsBlinking(true), 260);
    const t3 = window.setTimeout(() => setIsBlinking(false), 420);
    const t4 = window.setTimeout(() => setIsWiggling(false), 450);

    timersRef.current.push(t1, t2, t3, t4);
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label="Clippit"
      className={`fixed bottom-5 right-5 z-40 p-1 bg-transparent border-0 cursor-pointer select-none focus:outline-none transition-transform duration-200 hover:scale-110 active:scale-95 ${
        isWiggling ? '-rotate-6 scale-105' : ''
      }`}
    >
      <svg
        width="56"
        height="68"
        viewBox="0 0 100 120"
        className="drop-shadow-[0_6px_12px_rgba(15,23,42,0.28)]"
      >
        <defs>
          <linearGradient id="clippitWire" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#e2e8f0" />
            <stop offset="45%" stopColor="#94a3b8" />
            <stop offset="100%" stopColor="#475569" />
          </linearGradient>
        </defs>

        {/* Outer metallic shadow wire */}
        <path
          d="M 50 111
             C 30 111, 20 97, 20 75
             L 20 35
             C 20 17, 35 5, 52 5
             C 69 5, 82 17, 82 35
             L 82 82
             C 82 95, 73 103, 60 103
             C 47 103, 37 95, 37 82
             L 37 42
             C 37 33, 44 27, 52 27
             C 61 27, 67 33, 67 42
             L 67 76"
          fill="none"
          stroke="#334155"
          strokeWidth="8.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Metallic silver wire body */}
        <path
          d="M 50 111
             C 30 111, 20 97, 20 75
             L 20 35
             C 20 17, 35 5, 52 5
             C 69 5, 82 17, 82 35
             L 82 82
             C 82 95, 73 103, 60 103
             C 47 103, 37 95, 37 82
             L 37 42
             C 37 33, 44 27, 52 27
             C 61 27, 67 33, 67 42
             L 67 76"
          fill="none"
          stroke="url(#clippitWire)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Subtle paperclip specular highlight */}
        <path
          d="M 21 72 L 21 36 C 21 19, 35 7, 51 7 C 64 7, 75 15, 79 27"
          fill="none"
          stroke="#f8fafc"
          strokeWidth="1.5"
          strokeLinecap="round"
          opacity="0.75"
        />

        {/* Expressive Eyes & Eyebrows */}
        <g transform="translate(0, -1)">
          {/* Eyebrows (perk slightly during blink) */}
          <path
            d={isBlinking ? 'M 31 30 Q 40 24 49 29' : 'M 31 33 Q 40 27 49 32'}
            fill="none"
            stroke="#0f172a"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path
            d={isBlinking ? 'M 54 29 Q 63 24 72 30' : 'M 54 32 Q 63 27 72 33'}
            fill="none"
            stroke="#0f172a"
            strokeWidth="3"
            strokeLinecap="round"
          />

          {/* Eye Sockets */}
          <ellipse cx="40" cy="46" rx="9.5" ry="11.5" fill="#ffffff" stroke="#1e293b" strokeWidth="2.2" />
          <ellipse cx="62" cy="46" rx="9.5" ry="11.5" fill="#ffffff" stroke="#1e293b" strokeWidth="2.2" />

          {!isBlinking ? (
            <>
              <ellipse cx="41.5" cy="46.5" rx="4.6" ry="5.8" fill="#0f172a" />
              <circle cx="43.2" cy="43.8" r="1.6" fill="#ffffff" />
              <ellipse cx="63.5" cy="46.5" rx="4.6" ry="5.8" fill="#0f172a" />
              <circle cx="65.2" cy="43.8" r="1.6" fill="#ffffff" />
            </>
          ) : (
            <>
              <path
                d="M 32 46 Q 40 50 48 46"
                fill="none"
                stroke="#0f172a"
                strokeWidth="3"
                strokeLinecap="round"
              />
              <path
                d="M 54 46 Q 62 50 70 46"
                fill="none"
                stroke="#0f172a"
                strokeWidth="3"
                strokeLinecap="round"
              />
            </>
          )}
        </g>
      </svg>
    </button>
  );
};
