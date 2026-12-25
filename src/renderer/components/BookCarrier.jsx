import React from 'react';

export function BookCarrier({ width = 120, height = 44, mode = 'carry' }) {
  if (mode === 'verify') {
    return (
      <div className="book-carrier" aria-hidden="true">
        <svg viewBox="0 0 120 44" width={width} height={height} fill="none">
          <line x1="16" y1="39" x2="104" y2="39" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2" strokeLinecap="round" strokeDasharray="4 4" />
          <g className="verify-book-left">
            <rect x="24" y="13" width="22" height="24" rx="3" fill="#7eb88b" />
            <rect x="28" y="17" width="14" height="2.5" rx="1.2" fill="#f5faf6" fillOpacity="0.8" />
            <rect x="28" y="22" width="10" height="2.5" rx="1.2" fill="#f5faf6" fillOpacity="0.65" />
            <rect x="28" y="27" width="12" height="2.5" rx="1.2" fill="#f5faf6" fillOpacity="0.65" />
          </g>
          <g className="verify-book-right">
            <rect x="74" y="13" width="22" height="24" rx="3" fill="#e6be75" />
            <rect x="78" y="17" width="14" height="2.5" rx="1.2" fill="#fffdf7" fillOpacity="0.85" />
            <rect x="78" y="22" width="10" height="2.5" rx="1.2" fill="#fffdf7" fillOpacity="0.65" />
            <rect x="78" y="27" width="12" height="2.5" rx="1.2" fill="#fffdf7" fillOpacity="0.65" />
          </g>
          <g className="verify-magnifier">
            <circle cx="60" cy="20" r="8.5" fill="rgba(255,255,255,0.22)" stroke="currentColor" strokeWidth="2.4" />
            <line x1="66" y1="26" x2="73" y2="33" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
            <circle cx="57" cy="17" r="2" fill="#ffffff" fillOpacity="0.7" />
          </g>
        </svg>
      </div>
    );
  }

  return (
    <div className="book-carrier" aria-hidden="true">
      <svg viewBox="0 0 120 44" width={width} height={height} fill="none">
        <line x1="12" y1="39" x2="108" y2="39" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2" strokeLinecap="round" strokeDasharray="4 4" />
        <g className="carry-stack">
          <rect x="18" y="25" width="22" height="6" rx="2" fill="#7eb88b" />
          <rect x="20" y="26.5" width="14" height="2" rx="1" fill="#f5faf6" fillOpacity="0.65" />
          <rect x="16" y="18" width="24" height="6" rx="2" fill="#e6be75" />
          <rect x="18" y="19.5" width="16" height="2" rx="1" fill="#fffdf7" fillOpacity="0.7" />
          <rect x="19" y="11" width="21" height="6" rx="2" fill="#81b9c4" />
          <rect x="21" y="12.5" width="13" height="2" rx="1" fill="#f3fbfc" fillOpacity="0.65" />
          <circle cx="28" cy="35" r="2.2" fill="currentColor" fillOpacity="0.75" />
          <circle cx="34" cy="35" r="2.2" fill="currentColor" fillOpacity="0.75" />
        </g>
        <g className="flying-book">
          <rect x="54" y="10" width="18" height="5.5" rx="1.8" fill="#e89b82" />
          <rect x="56" y="11.5" width="11" height="1.8" rx="0.9" fill="#fff8f5" fillOpacity="0.7" />
        </g>
        <g className="shelf-pile">
          <rect x="82" y="30" width="22" height="6" rx="2" fill="#7eb88b" />
          <rect x="83" y="23" width="20" height="6" rx="2" fill="#e6be75" />
          <rect x="84" y="16" width="19" height="6" rx="2" fill="#81b9c4" className="top-shelf-book" />
        </g>
      </svg>
    </div>
  );
}
