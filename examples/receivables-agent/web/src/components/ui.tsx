import type { MouseEvent, ReactNode } from "react";
import { navigate } from "../router.ts";

const ICONS = {
  check: "M5 12l4 4L19 6",
  info: "M12 8h.01M12 12v4 M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
  play: "M6 4l13 8-13 8z",
  next: "M9 6l6 6-6 6",
  back: "M19 12H5m6 6-6-6 6-6",
  down: "M6 9l6 6 6-6",
  close: "M6 6l12 12M18 6 6 18",
  search: "M18 18l4 4M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0",
  bill: "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h5",
  mail: "M3 5h18v14H3zM3 5l9 7 9-7",
  wallet: "M20 9V6H5a2 2 0 0 1 0-4h12v4M3 4v14a2 2 0 0 0 2 2h15v-5M21 10h-5a2.5 2.5 0 0 0 0 5h5z",
  undo: "M8 5l-5 5 5 5M3 10h11a5 5 0 0 1 0 10h-2",
  calendar: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M8 14h2m4 0h2m-8 3h2",
  analysis: "M12 2l2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z",
  compare: "M9 5h12M3 5h1m5 7h12M3 12h1m5 7h12M3 19h1",
};
export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 17 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name]} />
    </svg>
  );
}

export const Spinner = () => <i className="spinner" aria-hidden="true" />;

export function Tag({ tone = "", icon, children }: { tone?: string; icon?: IconName; children: ReactNode }) {
  return <span className={`tag ${tone}`}>{icon && <Icon name={icon} size={14} />}{children}</span>;
}

export function Notice({ tone = "", title, children, action, spin }: {
  tone?: "" | "amber" | "green" | "red"; title: string; children?: ReactNode; action?: ReactNode; spin?: boolean;
}) {
  return (
    <div className={`notice ${tone}`} role="status">
      {spin ? <Spinner /> : <Icon name="info" size={20} />}
      <div><h3>{title}</h3>{children}</div>
      {action}
    </div>
  );
}

export function Blank({ title, children, action, icon = "info", spin, card = true }: {
  title: string; children?: ReactNode; action?: ReactNode; icon?: IconName; spin?: boolean; card?: boolean;
}) {
  return (
    <section className={`empty ${card ? "card" : ""}`}>
      <div className="disc">{spin ? <Spinner /> : <Icon name={icon} size={26} />}</div>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </section>
  );
}

export function Link({ to, className, children, label }: { to: string; className?: string; children: ReactNode; label?: string }) {
  const click = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
  return <a href={to} className={className} onClick={click} aria-label={label}>{children}</a>;
}

export function Masthead({ role }: { role: "viewer" | "manager" | null }) {
  return (
    <header className="mast">
      <div className="wrap nav">
        <Link className="brand" to="/investigations" label="정산노트 미수금 조사 홈">
          <svg viewBox="0 0 34 34" width="32" height="32" aria-hidden="true">
            <rect width="34" height="34" rx="10" fill="#09695d" />
            <path d="M9 8.5h16M9 14h9.5M9 20h4.5" stroke="white" strokeWidth="2.5" strokeLinecap="round" />
            <path d="m16.5 22 3.4 3.4L27 17" stroke="#8ceac7" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          </svg>
          정산노트
        </Link>
        <Link className="section" to="/investigations">미수금 조사</Link>
        <span className="demo">가상 자료</span>
        {role && <span className="profile" data-initial={role === "viewer" ? "조" : "정"}>{role === "viewer" ? "조회자" : "정산 담당자"}</span>}
      </div>
    </header>
  );
}
