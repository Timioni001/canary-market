"use client";

// The More menu's dropdown. Loaded by MoreMenu in the shell the first time a
// visitor reaches for the menu, so the Radix menu code stays off first load.

import { useState } from "react";
import { DropdownMenu } from "radix-ui";
import { MORE, ModeToggle, MoreTrigger, NAV, NavLink, isOn } from "./shell";

export function MoreMenuFull({ path, mobile = false, openOnMount = false }: { path: string; mobile?: boolean; openOnMount?: boolean }) {
  const [open, setOpen] = useState(openOnMount);
  const extra = mobile ? NAV.filter((n) => !n.mobile) : [];
  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>
        <MoreTrigger path={path} mobile={mobile} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side={mobile ? "top" : "bottom"} align={mobile ? "end" : "center"} sideOffset={8} collisionPadding={12}
          className="z-50 min-w-52 rounded-2xl border border-line bg-surface p-1.5 shadow-[0_12px_40px_rgb(0_0_0/0.18)] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95">
          {mobile && <div className="px-2 pb-2 pt-1 sm:hidden"><ModeToggle /></div>}
          {[...extra, ...MORE].map((n) => {
            const Icon = n.icon;
            const on = isOn(path, n.href);
            return (
              <DropdownMenu.Item key={n.href} asChild>
                <NavLink href={n.href} aria-current={on ? "page" : undefined} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm outline-none data-[highlighted]:bg-surface-3 ${on ? "font-medium text-ink" : "text-ink-2"}`}>
                  <Icon className="size-4" aria-hidden strokeWidth={1.8} />
                  {n.label}
                </NavLink>
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
