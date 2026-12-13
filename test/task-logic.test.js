import assert from "node:assert/strict";
import test from "node:test";
import {
  daysOverdue,
  effectiveDate,
  taskMatchesFilters,
  taskUrgency,
  weekStart,
  weeklyBalance,
} from "../task-logic.js";

const now = new Date(2026, 11, 13, 12);
const task = {
  space: "shared",
  assignees: ["me"],
  completed: [],
  status: "Новая",
  points: 3,
  priority: 3,
  count: true,
  due: "2026-12-18",
  time: "",
};
const filters = {
  priority: "3",
  urg: "all",
  space: "all",
  status: "all",
  category: "",
  assigned: "",
};

test("priority and urgency are independent", () => {
  const overdue = { ...task, due: "2026-12-11", priority: 1 };
  assert.equal(taskMatchesFilters(task, filters, now), true);
  assert.equal(taskMatchesFilters(overdue, filters, now), false);
  assert.equal(
    taskMatchesFilters(
      overdue,
      { ...filters, priority: "all", urg: "late" },
      now,
    ),
    true,
  );
  assert.equal(
    taskMatchesFilters(task, { ...filters, urg: "late" }, now),
    false,
  );
  assert.equal(taskUrgency({ ...task, due: "2026-12-13" }, now), "soon");
});

test("overdue tasks appear today while preserving their original deadline", () => {
  const overdue = { ...task, due: "2026-12-11" };
  assert.equal(weekStart("2026-12-13"), "2026-12-07");
  assert.equal(effectiveDate(overdue, "2026-12-13"), "2026-12-13");
  assert.equal(daysOverdue(overdue, "2026-12-13"), 2);
  assert.equal(overdue.due, "2026-12-11");
  assert.equal(
    effectiveDate({ ...overdue, status: "Выполнена" }, "2026-12-13"),
    "2026-12-11",
  );
});

test("balance splits shared points, ignores personal tasks and counts each deadline week once", () => {
  const both = {
    ...task,
    due: "2026-12-11",
    assignees: ["me", "partner"],
    completed: ["me"],
    status: "В процессе",
  };
  const tasks = [
    both,
    { ...both, space: "private" },
    { ...both, count: false },
  ];
  assert.deepEqual(weeklyBalance(tasks, "me", "2026-12-07", now), {
    planned: 1.5,
    earned: 1.5,
    assigned: 1,
    completed: 1,
    overdue: 0,
  });
  assert.deepEqual(weeklyBalance(tasks, "partner", "2026-12-07", now), {
    planned: 1.5,
    earned: 0,
    assigned: 1,
    completed: 0,
    overdue: 1,
  });
  assert.equal(weeklyBalance(tasks, "partner", "2026-12-14", now).planned, 0);
  assert.equal(
    weeklyBalance([{ ...both, completed: [] }], "me", "2026-12-07", now).earned,
    0,
  );
  assert.equal(weeklyBalance([task], "me", "2026-12-14", now).planned, 3);
});
