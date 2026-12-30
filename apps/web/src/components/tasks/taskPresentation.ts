import type { UserTaskPriority, UserTaskStatus } from "@t3tools/contracts/userTask";
import { msg, type Msg } from "gt-react";
import {
  CircleCheckIcon,
  CircleIcon,
  CirclePauseIcon,
  ClockIcon,
  type LucideIcon,
} from "lucide-react";

export const TASK_STATUSES = ["todo", "in_progress", "on_hold", "done"] as const;
export const TASK_PRIORITIES = ["low", "normal", "high"] as const;

export const isTaskStatus = (value: unknown): value is UserTaskStatus =>
  TASK_STATUSES.some((status) => status === value);
export const isTaskPriority = (value: unknown): value is UserTaskPriority =>
  TASK_PRIORITIES.some((priority) => priority === value);

export const TASK_STATUS_PRESENTATION: Record<
  UserTaskStatus,
  { readonly label: string | Msg; readonly icon: LucideIcon; readonly className: string }
> = {
  todo: {
    label: msg({ context: "task status: not started" })`To do`,
    icon: CircleIcon,
    className: "text-muted-foreground",
  },
  in_progress: {
    label: msg({ context: "task status" })`In progress`,
    icon: ClockIcon,
    className: "text-info",
  },
  on_hold: {
    label: msg({ context: "task status" })`On hold`,
    icon: CirclePauseIcon,
    className: "text-warning",
  },
  done: {
    label: msg({ context: "task status" })`Done`,
    icon: CircleCheckIcon,
    className: "text-success",
  },
};

export const TASK_PRIORITY_LABELS: Record<UserTaskPriority, string | Msg> = {
  low: msg({ context: "task priority" })`Low`,
  normal: msg({ context: "task priority" })`Normal`,
  high: msg({ context: "task priority" })`High`,
};
