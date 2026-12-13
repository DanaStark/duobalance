export const DONE = "Выполнена";

export function localDate(value = new Date()) {
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${value.getFullYear()}-${month}-${day}`;
}

export function shiftDate(value, days) {
  const result = new Date(value + "T12:00");
  result.setDate(result.getDate() + days);
  return localDate(result);
}

export function weekStart(value) {
  const weekday = new Date(value + "T12:00").getDay();
  return shiftDate(value, -((weekday + 6) % 7));
}

export function taskUrgency(task, now) {
  if (task.status === DONE) return "normal";
  const remaining = new Date(`${task.due}T${task.time || "23:59"}`) - now;
  if (remaining < 0) return "late";
  return remaining <= 86_400_000 ? "soon" : "normal";
}

export function effectiveDate(task, today) {
  return task.status !== DONE && task.due < today ? today : task.due;
}

export function daysOverdue(task, today) {
  return Math.max(0, (Date.parse(today) - Date.parse(task.due)) / 86_400_000);
}

export function taskMatchesFilters(task, filters, now) {
  return (
    (filters.priority === "all" ||
      Number(filters.priority) === task.priority) &&
    (filters.urg === "all" || filters.urg === taskUrgency(task, now)) &&
    (filters.space === "all" || filters.space === task.space) &&
    (filters.status === "all" || filters.status === task.status) &&
    (filters.category === "" || filters.category === task.category) &&
    (filters.assigned === "" || task.assignees.includes(filters.assigned))
  );
}

export function weeklyBalance(tasks, person, weekStart, now) {
  const weekEnd = shiftDate(weekStart, 6);
  const result = {
    planned: 0,
    earned: 0,
    assigned: 0,
    completed: 0,
    overdue: 0,
  };
  for (const task of tasks) {
    if (
      task.space !== "shared" ||
      !task.count ||
      !task.assignees.includes(person) ||
      task.due < weekStart ||
      task.due > weekEnd
    )
      continue;

    const share = task.points / task.assignees.length;
    result.planned += share;
    result.assigned += 1;
    if (task.completed.includes(person)) {
      result.earned += share;
      result.completed += 1;
    } else if (taskUrgency(task, now) === "late") {
      result.overdue += 1;
    }
  }
  return result;
}
