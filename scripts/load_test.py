"""Нагрузка на тестовый стенд: рекрутеры разных организаций одновременно смотрят вакансии и разбирают резюме.

    pip install --require-hashes -r .github/requirements/locust.txt
    locust -f scripts/load_test.py --headless -u 20 -r 5 -t 60s --host http://localhost:8080

Стенд поднимается как в workflow Stand: с HRA_AI_DEMO (настоящая модель здесь ни к чему и стоит денег)
и HRA_ALLOW_SIGNUP. На рабочем сервере не запускать: каждый рекрутер создаёт организацию.

Команда завершается ошибкой, если нарушен порог из LIMITS. Пороги с запасом на общий раннер GitHub:
они ловят запрос, который стал дольше в разы (потерянный индекс, N+1), а не процент туда-сюда.
"""
import time
import uuid

from locust import HttpUser, between, events, task

RESUMES = 8
# Адрес → сколько миллисекунд в 95% случаев; "*" — остальные чтения и записи. Загрузка: все рекрутеры сразу
# присылают по пачке, и сервер ищет в каждом резюме имена (Natasha), это упирается в процессор.
LIMITS = {"*": 800, "загрузка резюме": 20000, "анализ очередью": 60000}
MAX_FAILURES = 0.0


def resume(n: int) -> bytes:
    text = (f"Кандидат Номер{n} {uuid.uuid4().hex}\nemail: person{n}@example.com\n\nОпыт работы\n"
            f"ООО «Альфа», разработчик, 2018–2024\nКоммерческая разработка на Python {n % 9 + 1} лет, PostgreSQL, Docker.\n")
    return (text + "Проектировал сервисы, писал тесты, проводил код-ревью. " * 40).encode()


class Recruiter(HttpUser):
    wait_time = between(0.5, 1.5)

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.vacancy, self.candidates = "", []

    def on_start(self) -> None:
        self.client.headers["X-Requested-With"] = "hra"
        email = f"load-{uuid.uuid4().hex}@example.com"
        self.client.post("/api/auth/register", name="регистрация", json={
            "organization": "Нагрузка", "name": "Рекрутер", "email": email, "password": uuid.uuid4().hex})
        self.vacancy = self.client.post("/api/vacancies", name="POST /vacancies", json={
            "title": "Разработчик", "description": "", "requirements": [
                {"text": "Коммерческая разработка на Python", "kind": "must"}, {"text": "PostgreSQL", "kind": "nice"}]}).json()["id"]
        files = [("files", (f"{n}.txt", resume(n), "text/plain")) for n in range(RESUMES)]
        started = time.monotonic()
        with self.client.post(f"/api/vacancies/{self.vacancy}/candidates", files=files, name="загрузка резюме",
                              catch_response=True) as r:
            # Непринятое резюме сервер называет в errors, а отвечает всё равно 201: без сверки нагрузка тихо стала бы меньше.
            if r.ok and len(r.json()["candidates"]) != RESUMES:
                r.failure(f"принято не всё: {r.json()['errors']}")
        self.candidates = self._wait_analysis(started)

    def _wait_analysis(self, started: float) -> list[str]:
        """Дождаться воркера: сколько рекрутер ждёт отчёты по всей пачке."""
        failure = None
        while True:
            rows = self.client.get(f"/api/vacancies/{self.vacancy}/candidates", name="GET /vacancies/:id/candidates").json()
            if all(r["status"] == "done" for r in rows):
                break
            if time.monotonic() - started > 180 or any(r["status"] == "error" for r in rows):
                failure = RuntimeError(f"не проанализированы: {[r['status'] for r in rows]}")
                break
            time.sleep(1)
        self.environment.events.request.fire(request_type="", name="анализ очередью", response_length=0, exception=failure,
                                             response_time=(time.monotonic() - started) * 1000)
        return [r["id"] for r in rows]

    def _next(self) -> str:
        self.candidates.append(self.candidates.pop(0))
        return self.candidates[0]

    @task(4)
    def read_report(self) -> None:
        self.client.get(f"/api/candidates/{self._next()}", name="GET /candidates/:id")

    @task(3)
    def open_vacancy(self) -> None:
        with self.client.get(f"/api/vacancies/{self.vacancy}/candidates", name="GET /vacancies/:id/candidates",
                             catch_response=True) as r:
            # Под нагрузкой организации не должны перемешаться: у каждой ровно свои резюме.
            if r.ok and sorted(x["id"] for x in r.json()) != sorted(self.candidates):
                r.failure("в списке не те кандидаты")

    @task(2)
    def today(self) -> None:
        self.client.get("/api/today", name="GET /today")
        self.client.get("/api/candidates", name="GET /candidates")

    @task(2)
    def decide(self) -> None:
        self.client.put(f"/api/candidates/{self._next()}/decision", json={"decision": "invite"}, name="PUT /candidates/:id/decision")

    @task(1)
    def reports(self) -> None:
        self.client.get("/api/reports/analytics", name="GET /reports/analytics")


@events.quitting.add_listener
def judge(environment, **_kwargs) -> None:
    problems = []
    stats = environment.stats
    if not stats.total.num_requests or "анализ очередью" not in {name for name, _ in stats.entries}:
        problems.append("ни один рекрутер не дошёл до работы: нагрузки не было")
    if stats.total.fail_ratio > MAX_FAILURES:
        problems.append(f"ошибок: {stats.total.num_failures} из {stats.total.num_requests}")
    for (name, _), entry in stats.entries.items():
        limit, p95 = LIMITS.get(name, LIMITS["*"]), entry.get_response_time_percentile(0.95)
        if name != "регистрация" and p95 > limit:
            problems.append(f"{name}: 95% за {p95:.0f} мс, порог {limit} мс")
    for problem in problems:
        print(f"FAIL {problem}")
    environment.process_exit_code = 1 if problems else 0
