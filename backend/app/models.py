import uuid
from datetime import UTC, datetime

from sqlalchemy import JSON, BigInteger, Boolean, DateTime, Float, ForeignKey, Integer, String, Text, false, true
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


def _id() -> str:
    return uuid.uuid4().hex


def _now() -> datetime:
    return datetime.now(UTC)


class Organization(Base):
    __tablename__ = "organizations"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_id)
    name: Mapped[str] = mapped_column(String(255))
    # Срок хранения резюме в днях (152-ФЗ: не дольше, чем нужно для цели обработки). 0 — не удалять.
    retention_days: Mapped[int] = mapped_column(Integer, default=180, server_default="180")
    # Политика безопасности: простой выход, требования к паролю, срок действия пароля (security.SECURITY_DEFAULTS).
    security: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Vacancy(Base):
    __tablename__ = "vacancies"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    title: Mapped[str] = mapped_column(String(255))
    description: Mapped[str] = mapped_column(Text, default="")
    # Короткая сводка ИИ по пулу кандидатов: {"summary", "leaders", "gaps", "advice", "basis", "count", ...}.
    ai_summary: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    requirements: Mapped[list["Requirement"]] = relationship(
        back_populates="vacancy", cascade="all, delete-orphan", order_by="Requirement.position"
    )
    candidates: Mapped[list["Candidate"]] = relationship(
        back_populates="vacancy", cascade="all, delete-orphan", order_by="Candidate.created_at"
    )


class Requirement(Base):
    __tablename__ = "requirements"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    vacancy_id: Mapped[str] = mapped_column(ForeignKey("vacancies.id", ondelete="CASCADE"), index=True)
    text: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(String(16), default="must")  # must | nice
    # Важность внутри своего типа: 1 — обычная, 2 — повышенная, 3 — ключевая. Множитель к весу типа.
    weight: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    position: Mapped[int] = mapped_column(Integer, default=0)

    vacancy: Mapped[Vacancy] = relationship(back_populates="requirements")


class Candidate(Base):
    __tablename__ = "candidates"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    vacancy_id: Mapped[str] = mapped_column(ForeignKey("vacancies.id", ondelete="CASCADE"), index=True)
    file_name: Mapped[str] = mapped_column(String(255))
    content_type: Mapped[str] = mapped_column(String(128), default="")
    storage_key: Mapped[str] = mapped_column(String(255))
    # Имя хранится только у нас и в модель не уходит.
    display_name: Mapped[str] = mapped_column(String(255), default="")
    raw_text: Mapped[str] = mapped_column(Text, default="")
    anonymized_text: Mapped[str] = mapped_column(Text, default="")
    # Отпечаток текста резюме (extraction.text_fingerprint): одно резюме в вакансию дважды не попадёт.
    text_hash: Mapped[str] = mapped_column(String(64), default="", server_default="", index=True)
    status: Mapped[str] = mapped_column(String(16), default="uploaded")  # uploaded|processing|done|error
    error: Mapped[str] = mapped_column(Text, default="")
    decision: Mapped[str | None] = mapped_column(String(16), nullable=True)  # invite|reserve|reject
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    decided_by: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # Согласие кандидата на обработку ПДн: unknown | given | withdrawn
    consent: Mapped[str] = mapped_column(String(16), default="unknown", server_default="unknown")
    consent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Откуда резюме: upload — файл загрузили вручную; hh, superjob — импорт с площадки (ResumeSource).
    source: Mapped[str] = mapped_column(String(16), default="upload", server_default="upload")
    # Идентификатор резюме на площадке и ссылка на него: повторно то же резюме в вакансию не попадёт.
    source_ref: Mapped[str] = mapped_column(String(128), default="", server_default="", index=True)
    source_url: Mapped[str] = mapped_column(String(512), default="", server_default="")
    # Учётная запись площадки, через которую резюме импортировали (для открытия контактов).
    source_account_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # Чат рекрутера с моделью по этому резюме: [{role: user|assistant, text, at, author|model}].
    # Удаляется вместе с кандидатом; в модель уходит только обезличенный текст.
    chat: Mapped[list | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    vacancy: Mapped[Vacancy] = relationship(back_populates="candidates")
    analyses: Mapped[list["Analysis"]] = relationship(
        back_populates="candidate", cascade="all, delete-orphan", order_by="Analysis.created_at"
    )

    @property
    def latest_analysis(self) -> "Analysis | None":
        return self.analyses[-1] if self.analyses else None


class Analysis(Base):
    __tablename__ = "analyses"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    candidate_id: Mapped[str] = mapped_column(ForeignKey("candidates.id", ondelete="CASCADE"), index=True)
    result: Mapped[dict] = mapped_column(JSON)
    score: Mapped[int] = mapped_column(Integer)
    recommendation: Mapped[str] = mapped_column(String(16))  # good|mid|bad
    provider: Mapped[str] = mapped_column(String(64))
    model: Mapped[str] = mapped_column(String(128))
    prompt_version: Mapped[str] = mapped_column(String(32))
    # Отпечаток требований на момент анализа: если требования изменились, анализ устарел.
    requirements_hash: Mapped[str] = mapped_column(String(64), default="", server_default="")
    # Ключ кэша: хэш запроса к модели (промпт с требованиями и резюме) + провайдер + модель + версия промпта.
    # Тот же запрос повторно не отправляется: результат берётся из прошлого анализа.
    input_hash: Mapped[str] = mapped_column(String(64), default="", server_default="", index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    candidate: Mapped[Candidate] = relationship(back_populates="analyses")


class User(Base):
    """Пользователь. Таблица без RLS: по ней ищут при входе, до выбора организации."""
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    email: Mapped[str] = mapped_column(String(255), unique=True)
    name: Mapped[str] = mapped_column(String(255), default="")
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(16), default="recruiter")  # admin | recruiter
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=False)
    # Сотрудник зарегистрировался сам, а организация требует одобрения: войти нельзя, пока администратор
    # не одобрит заявку в «Настройки → Сотрудники».
    signup_pending: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # Личные настройки интерфейса (внешний вид, свёрнутое меню): хранятся на сервере, а не в браузере,
    # потому что у настольной программы адрес движка меняется при каждом запуске.
    prefs: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Когда пароль меняли в последний раз (для срока действия пароля). У старых записей пусто: берётся created_at.
    password_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, default=_now)
    # Режим «на этом компьютере»: хэш кода восстановления пароля. Пусто — учётная запись ещё не настроена
    # (первый запуск или программа обновлена со старой версии без входа), и программа покажет мастер настройки.
    recovery_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Двухфакторный вход (app/totp.py). Ключи хранятся только зашифрованными (keystore). Включён, когда задано
    # totp_enabled_at; totp_pending_enc — ключ, который человек ещё не подтвердил кодом из приложения.
    totp_secret_enc: Mapped[str] = mapped_column(Text, default="", server_default="")
    totp_pending_enc: Mapped[str] = mapped_column(Text, default="", server_default="")
    totp_enabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Интервал последнего принятого кода: тот же код второй раз не подойдёт.
    totp_last_step: Mapped[int] = mapped_column(BigInteger, default=0, server_default="0")
    # Неиспользованные резервные коды: «соль:хэш,хэш,…».
    backup_codes: Mapped[str] = mapped_column(Text, default="", server_default="")
    # «Не могу войти»: заявка владельцу с экрана входа. Пусто — заявки нет.
    access_requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # В заявке сказано, что телефон с кодами и резервные коды тоже потеряны.
    access_lost_second_step: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Invite(Base):
    """Приглашение сотрудника по ссылке. Таблица без RLS: по токену ищут до входа.
    Хранится только SHA-256 токена; сам токен есть только в ссылке, которую видел владелец."""
    __tablename__ = "invites"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)  # sha256(token)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    role: Mapped[str] = mapped_column(String(16), default="recruiter")
    # Необязательно: если указан, принять приглашение можно только с этим email.
    email: Mapped[str] = mapped_column(String(255), default="")
    created_by: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    used_by: Mapped[str] = mapped_column(String(32), default="")
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)


class ResetLink(Base):
    """Одноразовая ссылка для нового пароля. Таблица без RLS: по токену ищут до входа.
    Хранится только SHA-256 токена. У человека действует одна ссылка: новая отменяет прежнюю."""
    __tablename__ = "reset_links"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)  # sha256(token)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # Откуда ссылка: email — письмо самому человеку, owner — выдал владелец, console — команда на сервере,
    # hello — Windows Hello в программе на этом компьютере.
    kind: Mapped[str] = mapped_column(String(16))
    # Вместе с паролем снять второй шаг входа. Письмо этого не умеет: взломанный ящик не должен отключать защиту.
    reset_second_step: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AuthSession(Base):
    """Сессия входа. В БД хранится только SHA-256 токена, сам токен — в httpOnly cookie."""
    __tablename__ = "auth_sessions"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)  # sha256(token)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Последнее действие человека (не фоновое обновление экрана): для выхода при бездействии.
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    user: Mapped[User] = relationship()


class Job(Base):
    """Очередь фоновых задач в БД. Без RLS: воркер берёт задачи всех организаций."""
    __tablename__ = "jobs"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    kind: Mapped[str] = mapped_column(String(32))
    payload: Mapped[dict] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(16), default="queued", index=True)  # queued|running|done|failed
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, default=3)
    run_after: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    locked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    error: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class AuditEvent(Base):
    """Журнал действий пользователей."""
    __tablename__ = "audit_events"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    action: Mapped[str] = mapped_column(String(64))
    object_type: Mapped[str] = mapped_column(String(32), default="")
    object_id: Mapped[str] = mapped_column(String(64), default="")
    details: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)


class AIProvider(Base):
    """Подключение организации к OpenAI-совместимому API. Ключ хранится только зашифрованным."""
    __tablename__ = "ai_providers"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    name: Mapped[str] = mapped_column(String(64))
    base_url: Mapped[str] = mapped_column(String(512))
    # Как подключаться: openai_compatible — ключ в заголовке Bearer; gigachat — временный токен по ключу авторизации.
    kind: Mapped[str] = mapped_column(String(32), default="openai_compatible", server_default="openai_compatible")
    # Шаблон из каталога, по которому учётная запись создана (gigachat, yandex, cloudru, …): для подсказок в интерфейсе.
    template: Mapped[str] = mapped_column(String(32), default="", server_default="")
    # Параметры подключения без секретов: scope GigaChat, каталог Yandex.
    options: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    api_key_enc: Mapped[str] = mapped_column(Text, default="")
    # Последние 4 символа ключа: чтобы администратор узнал ключ, не видя его целиком.
    key_hint: Mapped[str] = mapped_column(String(8), default="")
    # Где обрабатываются данные: ru — в России (Cloud.ru, Yandex, свой сервер), foreign — за рубежом.
    region: Mapped[str] = mapped_column(String(16), default="ru", server_default="ru")
    # Сколько запросов к провайдеру одновременно (лимит провайдера и защита от 429).
    max_concurrency: Mapped[int] = mapped_column(Integer, default=4, server_default="4")
    # Поддерживает ли API response_format=json_object (у части OpenAI-совместимых API его нет).
    json_mode: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    # Проверка доступности (воркер раз в 5 минут): unknown | ok | error.
    status: Mapped[str] = mapped_column(String(16), default="unknown", server_default="unknown")
    status_error: Mapped[str] = mapped_column(String(255), default="", server_default="")
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class ResumeSource(Base):
    """Учётная запись работодателя на площадке с резюме (hh.ru, SuperJob).

    Секреты (client_secret, токены) хранятся только зашифрованными (keystore)."""
    __tablename__ = "resume_sources"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    # hh | superjob (app.sources.KINDS).
    kind: Mapped[str] = mapped_column(String(16))
    name: Mapped[str] = mapped_column(String(64))
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    client_id: Mapped[str] = mapped_column(String(255), default="")
    client_secret_enc: Mapped[str] = mapped_column(Text, default="")
    key_hint: Mapped[str] = mapped_column(String(8), default="")
    # Адрес возврата после входа на площадке: должен совпадать с указанным в настройках приложения площадки.
    redirect_uri: Mapped[str] = mapped_column(String(512), default="")
    # Параметры без секретов: контактная почта для User-Agent (hh), фильтры по умолчанию.
    options: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    access_token_enc: Mapped[str] = mapped_column(Text, default="")
    refresh_token_enc: Mapped[str] = mapped_column(Text, default="")
    token_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Кто вошёл на площадке: компания, менеджер, их идентификаторы (без контактов).
    account: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # disconnected | ok | error
    status: Mapped[str] = mapped_column(String(16), default="disconnected", server_default="disconnected")
    status_error: Mapped[str] = mapped_column(String(255), default="", server_default="")
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class AISettings(Base):
    """Настройки ИИ организации: модели по ролям, пресет, цены, бюджет и лимиты. Одна строка на организацию."""
    __tablename__ = "ai_settings"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True, unique=True)
    preset: Mapped[str] = mapped_column(String(16), default="economy")  # economy (дешевле всего) | balanced | quality | screening
    # Роль → провайдер и модель: fast, strong, fallback.
    roles: Mapped[dict] = mapped_column(JSON, default=dict)
    # {"model": {"in": руб за 1 млн входных токенов, "out": руб за 1 млн выходных}}
    prices: Mapped[dict] = mapped_column(JSON, default=dict)
    monthly_budget: Mapped[int] = mapped_column(Integer, default=0)  # рубли в месяц, 0 — без ограничения
    user_daily_limit: Mapped[int] = mapped_column(Integer, default=0)  # анализов на пользователя в сутки, 0 — без ограничения
    warn_percent: Mapped[int] = mapped_column(Integer, default=80)
    # Политика ПДн: ru_only — только провайдеры в России (по умолчанию), any — и зарубежные
    # (в модель всё равно уходит только обезличенный текст).
    pd_policy: Mapped[str] = mapped_column(String(16), default="ru_only", server_default="ru_only")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class AIUsage(Base):
    """Один вызов модели: токены и стоимость по ценам организации на момент вызова."""
    __tablename__ = "ai_usage"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    candidate_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    task: Mapped[str] = mapped_column(String(32))
    provider: Mapped[str] = mapped_column(String(64))
    model: Mapped[str] = mapped_column(String(128))
    tokens_in: Mapped[int] = mapped_column(Integer, default=0)
    tokens_out: Mapped[int] = mapped_column(Integer, default=0)
    cost: Mapped[float] = mapped_column(Float, default=0.0)  # рубли
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)
