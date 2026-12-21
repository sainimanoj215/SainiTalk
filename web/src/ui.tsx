import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { mdiAccount, mdiHome } from "@mdi/js";
import { groupOf } from "./model";

export const Icon = ({ path, size = 24, color = "currentColor" }: { path: string; size?: number; color?: string }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true"><path d={path} fill={color} /></svg>
);

export const IconButton = ({ icon, label, onClick, disabled, className = "" }: {
  icon: string; label: string; onClick?: (e: MouseEvent) => void; disabled?: boolean; className?: string;
}) => (
  <button className={"icon-btn " + className} aria-label={label} title={label} onClick={onClick} disabled={disabled}><Icon path={icon} /></button>
);

const COLORS = ["#e11d48", "#c026d3", "#7c3aed", "#2563eb", "#0284c7", "#0d9488", "#15803d", "#b45309", "#c2410c", "#be185d"];
/** Each person keeps one colour. */
export function colorOf(id = "") {
  let h = 0;
  for (const ch of id) h = (Math.imul(31, h) + ch.charCodeAt(0)) | 0;
  return COLORS[Math.abs(h) % COLORS.length];
}
export function Avatar({ name, size, color }: { name?: string; size: number; color: string }) {
  const letter = [...(name?.trim() ?? "")][0]?.toUpperCase();
  return <span className="avatar" aria-hidden="true" style={{ width: size, height: size, background: color, fontSize: size * 0.45 }}>{letter ?? <Icon path={mdiAccount} size={size * 0.7} />}</span>;
}
export const GroupAvatar = ({ id, size }: { id: string; size: number }) => {
  const g = groupOf(id)!;
  return id === "home" ? <span className="avatar" aria-hidden="true" style={{ width: size, height: size, background: g.color }}><Icon path={mdiHome} size={size * 0.6} /></span>
    : <Avatar name={g.name} size={size} color={g.color} />;
};

export interface MenuItem { label: string; onClick: () => void; danger?: boolean }
export function Menu({ items, at, onClose }: { items: MenuItem[]; at: { x: number; y: number }; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  useEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(at.x, innerWidth - r.width - 8)), y: Math.max(8, Math.min(at.y, innerHeight - r.height - 8)) });
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, []);
  return (
    <div className="overlay" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
      <div className="menu" role="menu" ref={ref} style={{ left: pos.x, top: pos.y }}>
        {items.map((i) => (
          <button key={i.label} role="menuitem" className={i.danger ? "danger" : ""} onClick={(e) => { e.stopPropagation(); onClose(); i.onClick(); }}>{i.label}</button>
        ))}
      </div>
    </div>
  );
}
/** Opens a menu under the button that was pressed. */
export const under = (e: MouseEvent) => { const r = e.currentTarget.getBoundingClientRect(); return { x: r.right - 200, y: r.bottom + 4 }; };

export function Dialog({ title, children, actions, onClose }: { title: string; children?: ReactNode; actions: MenuItem[]; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  return (
    <div className="overlay dim" onClick={onClose} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <div className="dialog" role="dialog" aria-label={title} tabIndex={-1} ref={box} onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {children}
        <div className="dialog-actions">
          {actions.map((a) => <button key={a.label} className={a.danger ? "text danger" : "text"} onClick={() => { onClose(); a.onClick(); }}>{a.label}</button>)}
          <button className="text" onClick={onClose}>{actions.length ? "Cancel" : "OK"}</button>
        </div>
      </div>
    </div>
  );
}

/** Press and hold on a phone, right-click on a computer. */
export function useHold(open: (at: { x: number; y: number }) => void) {
  const t = useRef(0), from = useRef({ x: 0, y: 0 }), held = useRef(false);
  const stop = () => clearTimeout(t.current);
  return {
    onContextMenu: (e: MouseEvent) => { e.preventDefault(); stop(); if (!held.current) open({ x: e.clientX, y: e.clientY }); },
    onPointerDown: (e: React.PointerEvent) => {
      held.current = false;
      if (e.pointerType === "mouse") return;
      from.current = { x: e.clientX, y: e.clientY };
      t.current = window.setTimeout(() => { held.current = true; navigator.vibrate?.(15); open(from.current); }, 450);
    },
    onPointerMove: (e: React.PointerEvent) => { if (Math.hypot(e.clientX - from.current.x, e.clientY - from.current.y) > 10) stop(); },
    onPointerUp: stop, onPointerCancel: stop,
    onClickCapture: (e: MouseEvent) => { if (held.current) { held.current = false; e.stopPropagation(); e.preventDefault(); } },
  };
}

export const Spinner = () => <span className="spinner" role="progressbar" aria-label="Loading" />;
