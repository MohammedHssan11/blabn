"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

export interface NavItem {
  href: string;
  label: string;
}

/**
 * Navigation links in the current language. The task entries stay visible; secondary pages sit under
 * «المزيد» (a disclosure that closes when a page opens or the person clicks elsewhere).
 * Receives plain strings only; it does no calculation.
 */
export function MainNav({ items, more = [], moreLabel = "", label }: { items: NavItem[]; more?: NavItem[]; moreLabel?: string; label: string }) {
  const pathname = usePathname();
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (details.current?.open && !details.current.contains(e.target as Node)) details.current.open = false;
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);
  useEffect(() => { if (details.current) details.current.open = false; }, [pathname]);
  let current: NavItem | undefined;
  let currentLength = 0;
  for (const item of [...items, ...more]) {
    const path = item.href.split("?")[0] ?? item.href;
    if (path.length > currentLength && (pathname === path || (path.split("/").length > 2 && pathname.startsWith(`${path}/`)))) {
      current = item;
      currentLength = path.length;
    }
  }
  return (
    <nav className="site-nav" aria-label={label}>
      {items.map((item) => (
        <Link key={item.href} href={item.href} aria-current={item === current ? "page" : undefined}>
          {item.label}
        </Link>
      ))}
      {more.length ? (
        <details className="nav-more" ref={details} onKeyDown={(event) => {
          if (event.key !== "Escape" || !event.currentTarget.open) return;
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }}>
          <summary data-active={current && more.includes(current) ? "true" : undefined}>{moreLabel}</summary>
          <div className="nav-more-menu">
            {more.map((item) => (
              <Link key={item.href} href={item.href} aria-current={item === current ? "page" : undefined}>{item.label}</Link>
            ))}
          </div>
        </details>
      ) : null}
    </nav>
  );
}
