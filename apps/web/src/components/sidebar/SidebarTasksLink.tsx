import { useAtomValue } from "@effect/atom-react";
import { Link, useLocation } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ListTodoIcon } from "lucide-react";

import { openUserTaskCountAtom } from "../../state/userTasks";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";

/** The way to the user's own to-do list, with how many tasks are open. */
export function SidebarTasksLink() {
  const gt = useGT();
  const openCount = useAtomValue(openUserTaskCountAtom);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const isActive = useLocation({
    select: (location) => /^\/tasks\/?$/.test(location.pathname),
  });
  if (openCount === null) return null;
  return (
    <SidebarMenuButton
      isActive={isActive}
      render={<Link to="/tasks" />}
      onClick={() => {
        if (isMobile) setOpenMobile(false);
      }}
    >
      <ListTodoIcon />
      <span className="min-w-0 flex-1 truncate">
        <T context="page with the user's own to-do list">Tasks</T>
      </span>
      {openCount > 0 ? (
        <span className="text-xs font-normal tabular-nums">
          <span aria-hidden>{openCount}</span>
          <span className="sr-only">{gt`${{ count: openCount }} open`}</span>
        </span>
      ) : null}
    </SidebarMenuButton>
  );
}
