import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { DotsSixVerticalIcon } from "@phosphor-icons/react";
import { useVirtualizer } from "@tanstack/react-virtual";

/** Dragging this close to the edge of the list scrolls it. */
const EDGE = 40;

export interface ListControl {
  /** Scrolls to an item. */
  show: (index: number) => void;
}

interface Props<T> {
  items: T[];
  idOf: (item: T) => number;
  nameOf: (item: T) => string;
  label: string;
  rowHeight: number;
  /** Drag rows by their handle only, for rows that can be clicked. */
  byGrip?: boolean;
  /** Whether the order is fixed for now. */
  fixed?: boolean;
  /** Called all through a drag, with each new order. */
  onReorder: (items: T[]) => void;
  /** Called once an item is dropped in a new place. */
  onDrop?: (items: T[]) => void;
  control?: Ref<ListControl>;
  children: (item: T, index: number) => ReactNode;
}

/** A list whose order can be changed by dragging, or with the arrow keys on a handle. */
export function ReorderList<T>(props: Props<T>) {
  const { items, idOf, nameOf, label, rowHeight, byGrip, fixed, onReorder, onDrop, control } =
    props;
  const scroller = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  /** The same, but up to date between two renders. */
  const held = useRef<number | null>(null);
  const pointer = useRef(0);
  /** The order that the drag under way led to, if it changed anything. */
  const moved = useRef<T[] | null>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    overscan: 5,
    getItemKey: (index) => idOf(items[index]),
  });
  useImperativeHandle(control, () => ({
    show: (index) => virtualizer.scrollToIndex(index, { align: "center" }),
  }));

  const move = (from: number, to: number) => {
    if (from < 0 || from === to || to < 0 || to >= items.length) return null;
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    onReorder(next);
    return next;
  };

  /** Moves the dragged item to the row under the pointer. */
  const follow = () => {
    if (held.current === null) return;
    const element = scroller.current!;
    const box = element.getBoundingClientRect();
    const past = Math.min(0, pointer.current - box.top - EDGE);
    const beyond = Math.max(0, pointer.current - box.bottom + EDGE);
    element.scrollTop += (past + beyond) / 3;
    const y = Math.min(Math.max(pointer.current, box.top), box.bottom - 1) - box.top;
    const row = Math.floor((y + element.scrollTop) / rowHeight);
    const from = items.findIndex((item) => idOf(item) === held.current);
    moved.current = move(from, Math.min(row, items.length - 1)) ?? moved.current;
  };
  const onFrame = useEffectEvent(follow);
  useEffect(() => {
    if (dragging === null) return;
    let frame = requestAnimationFrame(function step() {
      onFrame();
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragging]);

  return (
    <div
      className="reorder-list"
      data-by-grip={byGrip || undefined}
      ref={scroller}
      tabIndex={0}
      aria-label={label}
      onPointerMove={(event) => {
        pointer.current = event.clientY;
      }}
      onLostPointerCapture={() => {
        // Where it was let go, which may be since the last frame.
        follow();
        held.current = null;
        setDragging(null);
        if (moved.current) onDrop?.(moved.current);
        moved.current = null;
      }}
    >
      <ol style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map(({ key, index, start }) => {
          const item = items[index];
          const id = idOf(item);
          return (
            <li
              key={key}
              data-id={id}
              data-dragging={dragging === id || undefined}
              aria-posinset={index + 1}
              aria-setsize={items.length}
              style={{ height: rowHeight, transform: `translateY(${start}px)` }}
              onPointerDown={(event) => {
                if (event.button !== 0 || fixed) return;
                if (byGrip && !(event.target as Element).closest(".grip")) return;
                pointer.current = event.clientY;
                held.current = id;
                setDragging(id);
                scroller.current!.setPointerCapture(event.pointerId);
              }}
            >
              <button
                type="button"
                className="grip"
                disabled={fixed}
                aria-label={`Move ${nameOf(item)}`}
                title={fixed ? undefined : "Drag, or press Up and Down"}
                onKeyDown={(event) => {
                  const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
                  if (!step) return;
                  event.preventDefault();
                  const next = move(index, index + step);
                  if (next) onDrop?.(next);
                  virtualizer.scrollToIndex(Math.max(0, index + step));
                }}
              >
                <DotsSixVerticalIcon weight="bold" />
              </button>
              {props.children(item, index)}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
