import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { installSidebarTree } from "./sidebarTree";

function setup() {
  const root = document.createElement("div");
  document.body.append(root);
  let dispose: (() => void) | undefined;
  const row = (id: string, parent?: string) => {
    const element = document.createElement("button");
    element.dataset.sidebarRow = id;
    if (parent) element.dataset.sidebarParent = parent;
    element.textContent = id;
    root.append(element);
    return element;
  };
  return {
    root,
    row,
    install: () => {
      dispose = installSidebarTree(root);
    },
    [Symbol.dispose]() {
      dispose?.();
      root.remove();
    },
  };
}

function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("sidebar keyboard navigation", () => {
  it("moves focus without activating rows, clamps at the ends, and keeps every row in the Tab order", () => {
    using tree = setup();
    const first = tree.row("first");
    const second = tree.row("second");
    const last = tree.row("last");
    const activate = vi.fn();
    tree.root.addEventListener("click", activate);
    tree.install();
    first.focus();
    press(first, "ArrowDown");
    expect(document.activeElement).toBe(second);
    press(second, "End");
    expect(document.activeElement).toBe(last);
    press(last, "ArrowDown");
    expect(document.activeElement).toBe(last);
    press(last, "Home");
    expect(document.activeElement).toBe(first);
    expect(activate).not.toHaveBeenCalled();
    expect([first.tabIndex, second.tabIndex, last.tabIndex]).toEqual([0, 0, 0]);
  });

  it("expands a group before entering its first child and returns to the parent", () => {
    using tree = setup();
    const group = tree.row("project");
    group.setAttribute("aria-expanded", "false");
    group.addEventListener("click", () => {
      const expanded = group.getAttribute("aria-expanded") === "true";
      group.setAttribute("aria-expanded", String(!expanded));
      if (expanded) tree.root.querySelector('[data-sidebar-row="thread"]')?.remove();
      else tree.row("thread", "project");
    });
    tree.install();
    group.focus();
    press(group, "ArrowRight");
    expect(group.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(group);
    press(group, "ArrowRight");
    const child = document.activeElement as HTMLElement;
    expect(child.dataset.sidebarRow).toBe("thread");
    press(child, "ArrowLeft");
    expect(document.activeElement).toBe(group);
    press(group, "ArrowLeft");
    expect(group.getAttribute("aria-expanded")).toBe("false");
  });

  it("does not pull focus back after a click outside the rows", async () => {
    using tree = setup();
    const first = tree.row("first");
    tree.install();
    const text = document.createElement("p");
    text.textContent = "Chat text";
    document.body.append(text);
    using _text = { [Symbol.dispose]: () => text.remove() };
    const spacer = document.createElement("div");
    spacer.textContent = "Empty list space";
    tree.root.append(spacer);
    for (const target of [text, spacer]) {
      first.focus();
      await userEvent.click(target);
      expect(document.activeElement).toBe(document.body);
      // A status change re-renders the list while the user works elsewhere.
      tree.row(`second-${target.tagName}`);
      // The list's mutation observer callback is queued ahead of this continuation.
      await Promise.resolve();
      expect(document.activeElement).toBe(document.body);
    }
  });

  it("supports j/k/h/l navigation, [/] project group jumping, and Show more expansion", () => {
    using tree = setup();
    const projectA = tree.row("folder:a");
    projectA.setAttribute("aria-expanded", "true");
    const threadA1 = tree.row("thread:a1", "folder:a");
    const showMoreA = tree.row("folder:a:more", "folder:a");
    showMoreA.setAttribute("aria-expanded", "false");
    showMoreA.addEventListener("click", () => {
      const expanded = showMoreA.getAttribute("aria-expanded") === "true";
      showMoreA.setAttribute("aria-expanded", String(!expanded));
    });
    const projectB = tree.row("folder:b");
    projectB.setAttribute("aria-expanded", "false");
    projectB.addEventListener("click", () => {
      const expanded = projectB.getAttribute("aria-expanded") === "true";
      projectB.setAttribute("aria-expanded", String(!expanded));
      if (expanded) tree.root.querySelector('[data-sidebar-row="thread:b1"]')?.remove();
      else tree.row("thread:b1", "folder:b");
    });

    tree.install();
    projectA.focus();

    // j / k move across rows
    press(projectA, "j");
    expect(document.activeElement).toBe(threadA1);
    press(threadA1, "j");
    expect(document.activeElement).toBe(showMoreA);

    // l / h toggle Show more / Show less, and a second h returns to parent project
    press(showMoreA, "l");
    expect(showMoreA.getAttribute("aria-expanded")).toBe("true");
    press(showMoreA, "h");
    expect(showMoreA.getAttribute("aria-expanded")).toBe("false");
    press(showMoreA, "h");
    expect(document.activeElement).toBe(projectA);

    // ] / [ jump between top-level project groups
    press(projectA, "]");
    expect(document.activeElement).toBe(projectB);
    press(projectB, "l");
    expect(projectB.getAttribute("aria-expanded")).toBe("true");
    press(projectB, "l");
    const threadB1 = document.activeElement as HTMLElement;
    expect(threadB1.dataset.sidebarRow).toBe("thread:b1");
    // [ from inside a project jumps back to its folder header, then to previous project
    press(threadB1, "[");
    expect(document.activeElement).toBe(projectB);
    press(projectB, "[");
    expect(document.activeElement).toBe(projectA);
    // k from threadA1 moves back to projectA
    press(projectA, "j");
    press(threadA1, "k");
    expect(document.activeElement).toBe(projectA);
  });
});
