import React, { useState as S, useEffect as E, useRef } from "react";
import { createRoot } from "react-dom/client";
import { createClient } from "@supabase/supabase-js";
import {
  localDate,
  shiftDate as shift,
  taskUrgency,
  effectiveDate,
  daysOverdue,
  taskMatchesFilters,
  weeklyBalance,
  weekStart,
} from "./task-logic.js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_SUPABASE_ANON_KEY;
let db = null;
let configurationError = "";
try {
  if (supabaseUrl && supabaseKey) db = createClient(supabaseUrl, supabaseKey);
  else if (
    supabaseUrl ||
    supabaseKey ||
    (import.meta.env.PROD && import.meta.env.VITE_DUOBALANCE_DEMO !== "1")
  ) {
    configurationError = "Облачная база ещё не подключена.";
  }
} catch {
  configurationError = "Проверьте адрес облачной базы.";
}
const statuses = [
  "Новая",
  "К выполнению",
  "В процессе",
  "Отложена",
  "Выполнена",
];
const priorities = ["", "Низкий", "Средний", "Высокий"];
const read = (k, d) => {
  try {
    return JSON.parse(localStorage.getItem(k)) ?? d;
  } catch {
    return d;
  }
};
const uid = () => crypto.randomUUID();
const blank = () => ({
  title: "",
  description: "",
  space: "shared",
  assignee: "me",
  due: localDate(),
  time: "",
  priority: 2,
  points: 1,
  category: "Быт",
  count: true,
});
const categories = ["Быт", "Покупки", "Личное", "Другое"];
const errorText = (error) =>
  ({
    invalid_credentials: "Проверьте почту и пароль.",
    email_not_confirmed: "Подтвердите адрес электронной почты.",
    email_address_not_authorized:
      "Регистрация по почте пока недоступна. Обратитесь к владельцу приложения.",
    signup_disabled:
      "Открытая регистрация отключена. Обратитесь к владельцу приложения.",
    PGRST205: "Таблицы DuoBalance ещё не настроены.",
  })[error?.code] ||
  error?.message ||
  "Не удалось выполнить действие.";

function AuthScreen() {
  const [register, setRegister] = S(false);
  const [message, setMessage] = S("");
  const [busy, setBusy] = S(false);

  async function submit(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const email = fields.get("email").trim();
    const password = fields.get("password");
    setMessage("");
    setBusy(true);
    try {
      const { error, data } = register
        ? await db.auth.signUp({
            email,
            password,
            options: { data: { name: fields.get("name").trim() } },
          })
        : await db.auth.signInWithPassword({ email, password });
      if (error) setMessage(errorText(error));
      else if (register && !data.session)
        setMessage("Откройте письмо, подтвердите адрес и войдите.");
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>DuoBalance</h1>
      <p>Совместный планировщик</p>
      <form onSubmit={submit}>
        {register && (
          <label>
            Имя
            <input name="name" autoComplete="name" required maxLength={80} />
          </label>
        )}
        <label>
          Электронная почта
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Пароль
          <input
            name="password"
            type="password"
            autoComplete={register ? "new-password" : "current-password"}
            minLength={register ? 8 : undefined}
            required
          />
        </label>
        <button className="primary" disabled={busy}>
          {register ? "Создать аккаунт" : "Войти"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setRegister(!register);
            setMessage("");
          }}
        >
          {register ? "У меня есть аккаунт" : "Зарегистрироваться"}
        </button>
      </form>
      {message && <p role="status">{message}</p>}
    </main>
  );
}

function Root() {
  const [session, setSession] = S(undefined);
  E(() => {
    if (!db) return;
    const { data } = db.auth.onAuthStateChange((_, current) =>
      setSession(current),
    );
    return () => data.subscription.unsubscribe();
  }, []);

  if (configurationError)
    return (
      <main>
        <h1>DuoBalance</h1>
        <p role="status">{configurationError}</p>
      </main>
    );
  if (!db) return <App />;
  if (session === undefined)
    return (
      <main>
        <h1>DuoBalance</h1>
        <p role="status">Загрузка…</p>
      </main>
    );
  return session ? (
    <App key={session.user.id} userId={session.user.id} />
  ) : (
    <AuthScreen />
  );
}

function App({ userId = "me" }) {
  const [profile, setProfile] = S(null),
    [partner, setPartner] = S(null),
    [tasks, setTasks] = S(() => (db ? [] : read("tasks", []))),
    [events, setEvents] = S(() => (db ? [] : read("events", []))),
    [tab, T] = S("Мои"),
    [dark, D] = S(() => read("dark", false)),
    [now, setNow] = S(() => new Date()),
    [week, W] = S(() => weekStart(localDate())),
    [day, Day] = S(""),
    [priority, P] = S("all"),
    [urg, U] = S("all"),
    [space, Sp] = S("all"),
    [status, St] = S("all"),
    [category, setCategory] = S(""),
    [assigned, setAssigned] = S(""),
    [board, setBoard] = S(false),
    [form, F] = S(blank),
    [editing, Ed] = S(null),
    [error, Err] = S(""),
    [name, Name] = S(""),
    [code, Code] = S(""),
    [saving, setSaving] = S(false),
    [cats, Cats] = S(() => read(db ? `cats:${userId}` : "cats", categories)),
    [newcat, NC] = S(""),
    [event, Ev] = S({
      title: "",
      due: localDate(),
      time: "",
      place: "",
      description: "",
    });
  const me = userId;
  const other = db ? partner?.id : "partner";
  const today = localDate(now);
  const request = useRef(null);
  const saveInProgress = useRef(false);
  const who = (id) =>
    id === me ? profile?.name || "Я" : partner?.name || "Партнёр";
  const fail = (e) => Err(errorText(e));
  E(() => {
    document.documentElement.dataset.dark = dark;
    localStorage.setItem("dark", JSON.stringify(dark));
  }, [dark]);
  E(() => {
    localStorage.setItem(db ? `cats:${userId}` : "cats", JSON.stringify(cats));
    if (!db) {
      localStorage.setItem("tasks", JSON.stringify(tasks));
      localStorage.setItem("events", JSON.stringify(events));
    }
  }, [tasks, events, cats, userId]);
  E(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  async function load() {
    if (!db) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const [p, t, e] = await Promise.all([
      db.from("profiles").select("*").abortSignal(controller.signal),
      db.from("tasks").select("*").abortSignal(controller.signal),
      db.from("events").select("*").abortSignal(controller.signal),
    ]);
    if (controller.signal.aborted) return;
    request.current = null;
    if (p.error || t.error || e.error)
      return fail(p.error || t.error || e.error);
    setProfile(p.data.find((x) => x.id === me));
    setPartner(p.data.find((x) => x.id !== me));
    setTasks(t.data);
    setEvents(e.data);
  }
  E(() => {
    if (!db || !me) return;
    load();
    const timer = setInterval(() => {
      if (!request.current && !document.hidden) load();
    }, 5000);
    return () => {
      clearInterval(timer);
      request.current?.abort();
    };
  }, [me]);
  async function remove(t) {
    if (!confirm("Удалить задачу?")) return;
    if (db) {
      const { error } = await db.from("tasks").delete().eq("id", t.id);
      if (error) return fail(error);
      load();
    } else setTasks((a) => a.filter((x) => x.id !== t.id));
  }
  async function submit(e) {
    e.preventDefault();
    const assignees =
      form.space === "private" || form.assignee === "me"
        ? [me]
        : form.assignee === "both"
          ? [me, other]
          : [other];
    if (assignees.some((x) => !x)) return Err("Сначала подключите партнёра.");
    if (!form.title.trim()) return Err("Введите название задачи.");
    if (db && !profile) return Err("Дождитесь загрузки профиля.");
    if (saveInProgress.current) return;
    saveInProgress.current = true;
    setSaving(true);
    Err("");
    const { assignee, ...fields } = form;
    const task = {
      ...fields,
      title: fields.title.trim(),
      pair_id: fields.space === "shared" ? profile?.pair_id || null : null,
      assignees,
      count: fields.space === "shared" && fields.count,
    };
    try {
      if (db) {
        const query = db.from("tasks");
        const { error } = await (editing
          ? query.update(task).eq("id", editing).select("id").single()
          : query.insert({ ...task, id: uid(), author: me }));
        if (error) return fail(error);
        await load();
      } else {
        const id = editing || uid();
        const old = tasks.find((item) => item.id === editing);
        const completed = (old?.completed ?? []).filter((person) =>
          assignees.includes(person),
        );
        const changed =
          old &&
          (old.assignees.length !== assignees.length ||
            old.assignees.some((person) => !assignees.includes(person)));
        const nextStatus = changed
          ? completed.length === assignees.length
            ? "Выполнена"
            : completed.length
              ? "В процессе"
              : "Новая"
          : (old?.status ?? "Новая");
        const completedAt =
          nextStatus === "Выполнена"
            ? (old?.completed_at ?? new Date().toISOString())
            : null;
        const updated = {
          ...old,
          ...task,
          id,
          author: me,
          completed,
          status: nextStatus,
          completed_at: completedAt,
        };
        setTasks((items) => [
          ...items.filter((item) => item.id !== id),
          updated,
        ]);
      }
      F(blank());
      Ed(null);
      W(weekStart(task.due < today ? today : task.due));
      Day("");
      P("all");
      U("all");
      Sp("all");
      St("all");
      setCategory("");
      setAssigned("");
      T(assignees.includes(me) ? "Мои" : "Общие");
    } finally {
      saveInProgress.current = false;
      setSaving(false);
    }
  }
  async function move(t, s) {
    if (!t.assignees.includes(me)) return;
    let completed =
      s === "Выполнена"
        ? [...new Set([...t.completed, me])]
        : t.completed.filter((x) => x !== me);
    let final =
      s === "Выполнена" && completed.length < t.assignees.length
        ? "В процессе"
        : s;
    if (db) {
      const { error } = await db.rpc("move_task", {
        task_id: t.id,
        next_status: s,
      });
      if (error) return fail(error);
      load();
    } else {
      const updated = {
        ...t,
        status: final,
        completed,
        completed_at: final === "Выполнена" ? new Date().toISOString() : null,
      };
      setTasks((items) =>
        items.map((item) => (item.id === t.id ? updated : item)),
      );
    }
  }
  function edit(t) {
    F({
      ...blank(),
      title: t.title,
      description: t.description ?? "",
      space: t.space,
      assignee:
        t.assignees.length === 2
          ? "both"
          : t.assignees[0] === me
            ? "me"
            : "partner",
      due: t.due,
      time: t.time ?? "",
      priority: t.priority,
      points: t.points,
      category: t.category,
      count: t.count,
    });
    Ed(t.id);
    T("Создать");
  }
  const urgency = (task) => taskUrgency(task, now);
  const effective = (task) => effectiveDate(task, today);
  const myWeek = tasks.filter(
    (task) =>
      task.assignees.includes(me) &&
      effective(task) >= week &&
      effective(task) <= shift(week, 6),
  );
  const visible = tasks
    .filter(
      (t) =>
        (tab === "История"
          ? t.status === "Выполнена"
          : t.status !== "Выполнена") &&
        (tab === "Общие" ? t.space === "shared" : t.assignees.includes(me)) &&
        (tab === "История" ||
          (day
            ? effective(t) === day
            : effective(t) >= week && effective(t) <= shift(week, 6))) &&
        taskMatchesFilters(
          t,
          {
            priority,
            urg,
            space,
            status,
            category,
            assigned: tab === "Общие" ? assigned : "",
          },
          now,
        ),
    )
    .sort((a, b) => b.priority - a.priority || a.due.localeCompare(b.due));
  const taskCategories = [
    ...new Set([...cats, ...tasks.map((task) => task.category)]),
  ];
  const overdueDays = (task) => daysOverdue(task, today);
  const alerts = tasks.filter(
    (task) =>
      task.assignees.includes(me) &&
      (urgency(task) !== "normal" ||
        (task.status === "Новая" && task.author !== me)),
  );
  const pendingEvents = events.filter(
    (item) =>
      item.author !== me &&
      item.response === "Ожидает подтверждения" &&
      item.due >= today,
  );
  async function saveEvent(e) {
    e.preventDefault();
    if (saveInProgress.current) return;
    const x = {
      ...event,
      title: event.title.trim(),
      id: uid(),
      author: me,
      pair_id: profile?.pair_id || null,
    };
    if (!x.title) return Err("Введите название события.");
    if (db && !partner) return Err("Подключите партнёра");
    saveInProgress.current = true;
    setSaving(true);
    Err("");
    try {
      if (db) {
        const { error } = await db.from("events").insert(x);
        if (error) return fail(error);
        await load();
      } else
        setEvents((a) => [...a, { ...x, response: "Ожидает подтверждения" }]);
      W(weekStart(x.due));
      Day("");
      Ev({ title: "", due: today, time: "", place: "", description: "" });
    } finally {
      saveInProgress.current = false;
      setSaving(false);
    }
  }
  async function respond(x, response) {
    if (db) {
      const { error } = await db.rpc("respond_event", {
        event_id: x.id,
        answer: response,
      });
      if (error) return fail(error);
      load();
    } else
      setEvents((a) => a.map((v) => (v.id === x.id ? { ...v, response } : v)));
  }
  const select = (value, onChange, options, label) => (
    <select
      value={value}
      aria-label={label}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
  const field = (key, label, type = "text") => (
    <label>
      {label}
      <input
        type={type}
        required={["title", "due"].includes(key)}
        value={form[key]}
        onChange={(e) => F({ ...form, [key]: e.target.value })}
      />
    </label>
  );
  function taskCard(t) {
    return (
      <article
        key={t.id}
        className={
          urgency(t) === "late" ? "late" : urgency(t) === "soon" ? "soon" : ""
        }
      >
        <h3>
          {t.space === "private" ? "🔒 " : ""}
          {t.title}
        </h3>
        <small>
          {t.category} · {t.points} балл. · {t.assignees.map(who).join(", ")}
        </small>
        {t.description && <p>{t.description}</p>}
        <div className="row">
          <span>
            {t.due} {t.time || "23:59"}
          </span>
          <b className={`priority-${t.priority}`}>
            {priorities[t.priority]} приоритет
          </b>
        </div>
        {urgency(t) === "late" && (
          <p className="error">
            {overdueDays(t)
              ? `Просрочена · дней: ${overdueDays(t)}`
              : "Просрочена сегодня"}
          </p>
        )}
        {urgency(t) === "soon" && <small>Дедлайн близко</small>}
        {t.assignees.length > 1 && (
          <p>
            <small>
              Подтвердили выполнение: {t.completed.length} из{" "}
              {t.assignees.length}
            </small>
          </p>
        )}
        <div className="row task-actions">
          {t.assignees.includes(me) ? (
            select(
              t.completed.includes(me) ? "Выполнена" : t.status,
              (s) => move(t, s),
              statuses.map((s) => [s, s]),
              `Статус задачи «${t.title}»`,
            )
          ) : (
            <span>{t.status}</span>
          )}
          {t.author === me && (
            <>
              <button onClick={() => edit(t)}>Изменить</button>
              <button onClick={() => remove(t)}>Удалить</button>
            </>
          )}
        </div>
      </article>
    );
  }

  const balance = [me, other]
    .filter(Boolean)
    .map((id) => ({ id, ...weeklyBalance(tasks, id, week, now) }));
  const planned = balance.reduce((sum, item) => sum + item.planned, 0);
  const earned = balance.reduce((sum, item) => sum + item.earned, 0);
  const percent = (part, total) =>
    total ? Math.round((part / total) * 100) : 0;
  const completedThisWeek = myWeek.filter((task) =>
    task.completed.includes(me),
  ).length;
  return (
    <main>
      <header>
        <strong>DuoBalance</strong>
        <div className="header-actions">
          <button aria-label="Уведомления" onClick={() => T("Уведомления")}>
            🔔 {alerts.length + pendingEvents.length || ""}
          </button>
          <button aria-label="Настройки" onClick={() => T("Профиль")}>
            ⚙
          </button>
        </div>
      </header>
      {!db && <small>Локальный режим · данные только на этом устройстве</small>}
      {error && (
        <p role="alert" className="error" onClick={() => Err("")}>
          {error}
        </p>
      )}
      {["Мои", "Общие", "История"].includes(tab) && (
        <>
          <h1>
            {tab === "Мои"
              ? "Мои задачи"
              : tab === "Общие"
                ? "Общие задачи"
                : "История"}
          </h1>
          {tab !== "История" && (
            <>
              <div className="row">
                <button
                  onClick={() => {
                    W(shift(week, -7));
                    Day("");
                  }}
                >
                  ‹
                </button>
                <button
                  onClick={() =>
                    Day(
                      day
                        ? ""
                        : today >= week && today <= shift(week, 6)
                          ? today
                          : week,
                    )
                  }
                >
                  {day ? "Показать неделю" : "Показать день"}
                </button>
                <button
                  onClick={() => {
                    W(shift(week, 7));
                    Day("");
                  }}
                >
                  ›
                </button>
              </div>
              <p>
                {week} — {shift(week, 6)}
              </p>
              <div className="days">
                {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((n, i) => (
                  <button
                    className={day === shift(week, i) ? "active" : ""}
                    key={n}
                    onClick={() => Day(shift(week, i))}
                  >
                    {n}
                    <br />
                    {shift(week, i).slice(-2)}
                  </button>
                ))}
              </div>
            </>
          )}
          {tab === "Мои" && (
            <article>
              <h2>Прогресс недели</h2>
              <p>
                {completedThisWeek} из {myWeek.length} задач выполнено
              </p>
              <progress
                aria-label="Прогресс недели"
                value={completedThisWeek}
                max={myWeek.length || 1}
              />
            </article>
          )}
          {tab === "Общие" && (
            <button aria-pressed={board} onClick={() => setBoard(!board)}>
              {board ? "Показать список" : "Показать воронку"}
            </button>
          )}
          <div className="filters">
            {select(
              priority,
              P,
              [
                ["all", "Все приоритеты"],
                ...priorities.slice(1).map((p, i) => [i + 1, p]),
              ],
              "Приоритет",
            )}
            {select(
              urg,
              U,
              [
                ["all", "Любая срочность"],
                ["soon", "Дедлайн близко"],
                ["late", "Просроченные"],
              ],
              "Срочность",
            )}
            {select(
              space,
              Sp,
              [
                ["all", "Все пространства"],
                ["private", "Личные"],
                ["shared", "Совместные"],
              ],
              "Пространство",
            )}
            {select(
              status,
              St,
              [["all", "Все статусы"], ...statuses.map((s) => [s, s])],
              "Статус",
            )}
            {select(
              category,
              setCategory,
              [
                ["", "Все категории"],
                ...taskCategories.map((item) => [item, item]),
              ],
              "Категория",
            )}
            {tab === "Общие" &&
              select(
                assigned,
                setAssigned,
                [
                  ["", "Все ответственные"],
                  [me, "Я"],
                  ...(other ? [[other, who(other)]] : []),
                ],
                "Ответственный",
              )}
          </div>
          {visible.length === 0 && (
            <p className="muted">Нет задач по выбранным параметрам.</p>
          )}
          {tab === "Общие" && board
            ? statuses.slice(0, -1).map((stage) => (
                <section key={stage}>
                  <h2>{stage}</h2>
                  {visible
                    .filter((task) => task.status === stage)
                    .map(taskCard)}
                </section>
              ))
            : visible.map(taskCard)}
        </>
      )}
      {tab === "Создать" && (
        <form onSubmit={submit}>
          <h1>{editing ? "Редактирование" : "Новая задача"}</h1>
          {field("title", "Название")}
          {field("description", "Описание")}
          <label>
            Пространство
            {select(
              form.space,
              (v) =>
                F({
                  ...form,
                  space: v,
                  assignee: v === "private" ? "me" : form.assignee,
                }),
              [
                ["shared", "Совместное"],
                ["private", "Личное"],
              ],
              "Пространство",
            )}
          </label>
          {form.space === "shared" && (
            <label>
              Ответственный
              {select(
                form.assignee,
                (v) => F({ ...form, assignee: v }),
                [
                  ["me", "Я"],
                  ...(other
                    ? [
                        ["partner", "Партнёр"],
                        ["both", "Оба"],
                      ]
                    : []),
                ],
                "Ответственный",
              )}
            </label>
          )}
          {field("due", "Дедлайн", "date")}
          {field("time", "Время", "time")}
          <label>
            Приоритет
            {select(
              form.priority,
              (v) => F({ ...form, priority: +v }),
              priorities.slice(1).map((p, i) => [i + 1, p]),
              "Приоритет",
            )}
          </label>
          <label>
            Сложность
            {select(
              form.points,
              (v) => F({ ...form, points: +v }),
              [
                [1, "1 — лёгкая"],
                [2, "2 — средняя"],
                [3, "3 — сложная"],
              ],
              "Сложность",
            )}
          </label>
          <label>
            Категория
            {select(
              form.category,
              (v) => F({ ...form, category: v }),
              [...new Set([...taskCategories, form.category])].map((c) => [
                c,
                c,
              ]),
              "Категория",
            )}
          </label>
          {form.space === "shared" && (
            <label className="check">
              <input
                type="checkbox"
                checked={form.count}
                onChange={(e) => F({ ...form, count: e.target.checked })}
              />
              Учитывать в общей нагрузке
            </label>
          )}
          <button className="primary" disabled={saving}>
            Сохранить
          </button>
        </form>
      )}
      {tab === "Планы" && (
        <>
          <h1>Наш календарь</h1>
          <div className="row">
            <button onClick={() => W(shift(week, -7))}>‹</button>
            {week} — {shift(week, 6)}
            <button onClick={() => W(shift(week, 7))}>›</button>
          </div>
          {Array.from({ length: 7 }, (_, i) => shift(week, i)).map((d) => (
            <article key={d}>
              <b>{d}</b>
              {tasks
                .filter((t) => t.due === d)
                .map((t) => (
                  <p key={t.id}>
                    {t.time || "23:59"} {t.title}
                  </p>
                ))}
              {events
                .filter((x) => x.due === d)
                .map((x) => (
                  <div key={x.id}>
                    <h3>{x.title}</h3>
                    <p>
                      {x.time} {x.place} {x.description}
                    </p>
                    <small>
                      {who(x.author)} · {x.response}
                    </small>
                    {x.author !== me && (
                      <div className="row">
                        <button onClick={() => respond(x, "Подтверждено")}>
                          Принять
                        </button>
                        <button onClick={() => respond(x, "Отклонено")}>
                          Отклонить
                        </button>
                      </div>
                    )}
                  </div>
                ))}
            </article>
          ))}
          <form onSubmit={saveEvent}>
            <h2>Новое событие</h2>
            {[
              ["title", "Название", "text"],
              ["due", "Дата", "date"],
              ["time", "Время", "time"],
              ["place", "Место", "text"],
              ["description", "Описание", "text"],
            ].map(([k, l, t]) => (
              <label key={k}>
                {l}
                <input
                  required={k === "title" || k === "due"}
                  type={t}
                  value={event[k]}
                  onChange={(e) => Ev({ ...event, [k]: e.target.value })}
                />
              </label>
            ))}
            <button className="primary" disabled={saving}>
              Добавить событие
            </button>
          </form>
        </>
      )}
      {tab === "Баланс" && (
        <>
          <h1>Наш баланс</h1>
          <div className="row">
            <button onClick={() => W(shift(week, -7))}>‹</button>
            {week} — {shift(week, 6)}
            <button onClick={() => W(shift(week, 7))}>›</button>
          </div>
          <article>
            <h2>Запланированная нагрузка</h2>
            <progress
              aria-label={`Доля «${who(me)}»`}
              value={percent(balance[0].planned, planned)}
              max={100}
            />
            <h2>Выполненная нагрузка</h2>
            <progress
              aria-label={`Доля «${who(me)}»`}
              value={percent(balance[0].earned, earned)}
              max={100}
            />
            {balance.map((item) => (
              <section key={item.id}>
                <h3>{who(item.id)}</h3>
                <p>
                  Запланировано: {item.planned} балл. (
                  {percent(item.planned, planned)}%)
                </p>
                <p>
                  Выполнено: {item.earned} балл. ({percent(item.earned, earned)}
                  %)
                </p>
                <small>
                  Задач: {item.assigned} · Выполнено: {item.completed} ·
                  Просрочено: {item.overdue}
                </small>
              </section>
            ))}
          </article>
        </>
      )}
      {tab === "Уведомления" && (
        <>
          <h1>Уведомления</h1>
          {!alerts.length && !pendingEvents.length && (
            <p>Пока здесь ничего нет.</p>
          )}
          {alerts.map(taskCard)}
          {pendingEvents.map((item) => (
            <article key={item.id}>
              <h3>{item.title}</h3>
              <p>
                {item.due} {item.time}
              </p>
              <button
                onClick={() => {
                  W(weekStart(item.due));
                  Day("");
                  T("Планы");
                }}
              >
                Открыть в календаре
              </button>
            </article>
          ))}
        </>
      )}
      {tab === "Профиль" && (
        <>
          <h1>Настройки</h1>
          <button onClick={() => D(!dark)}>
            {dark ? "Светлая" : "Тёмная"} тема
          </button>
          <button
            onClick={() => {
              P("all");
              U("all");
              Sp("all");
              St("all");
              setCategory("");
              T("История");
            }}
          >
            История выполненных
          </button>
          <h2>Категории</h2>
          <p>{cats.join(" · ")}</p>
          <div className="row">
            <input
              value={newcat}
              onChange={(e) => NC(e.target.value)}
              placeholder="Новая категория"
            />
            <button
              onClick={() => {
                if (newcat.trim()) Cats([...new Set([...cats, newcat.trim()])]);
                NC("");
              }}
            >
              Добавить
            </button>
          </div>
          {db && profile && (
            <>
              <h2>{profile?.name}</h2>
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  const { error } = await db.rpc("rename_profile", {
                    display_name: name,
                  });
                  if (error) return fail(error);
                  Name("");
                  load();
                }}
              >
                <label>
                  Изменить имя
                  <input
                    value={name}
                    onChange={(event) => Name(event.target.value)}
                    required
                    maxLength={80}
                  />
                </label>
                <button>Сохранить имя</button>
              </form>
              <p>
                {partner ? `Партнёр: ${partner.name}` : "Партнёр не подключён"}
              </p>
              {profile.invite_code && (
                <>
                  <p className="invite-code">
                    Код приглашения: <code>{profile.invite_code}</code>
                  </p>
                  <button
                    onClick={async (event) => {
                      try {
                        await navigator.clipboard.writeText(
                          profile.invite_code,
                        );
                      } catch {
                        Err("Выделите и скопируйте код вручную.");
                      }
                    }}
                  >
                    Скопировать код
                  </button>
                </>
              )}
              {!partner && (
                <div className="row">
                  <input
                    value={code}
                    onChange={(e) => Code(e.target.value)}
                    placeholder="Код партнёра"
                    aria-label="Код партнёра"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                  <button
                    onClick={async () => {
                      const { error } = await db.rpc("join_pair", {
                        invite: code,
                      });
                      if (error) fail(error);
                      else {
                        Code("");
                        Err("");
                        load();
                      }
                    }}
                  >
                    Подключить
                  </button>
                </div>
              )}
            </>
          )}
          {db && (
            <button
              onClick={async () => {
                const { error } = await db.auth.signOut({ scope: "local" });
                if (error) fail(error);
              }}
            >
              Выйти
            </button>
          )}
        </>
      )}
      <nav>
        {["Мои", "Общие", "Создать", "Планы", "Баланс"].map((n, i) => (
          <button
            key={n}
            className={tab === n ? "selected" : ""}
            aria-current={tab === n ? "page" : undefined}
            onClick={() => {
              if (n === "Создать") {
                F(blank());
                Ed(null);
              }
              T(n);
            }}
          >
            <span aria-hidden="true">{["⌂", "☷", "＋", "▦", "◔"][i]}</span>
            {n}
          </button>
        ))}
      </nav>
    </main>
  );
}
createRoot(document.getElementById("root")).render(<Root />);
if (import.meta.env.PROD && "serviceWorker" in navigator)
  navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}sw.js`)
    .catch(console.error);
