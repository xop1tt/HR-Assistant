from sqlalchemy.orm import Session

from .models import AuditEvent


def audit(db: Session, org_id: str, user_id: str | None, action: str, object_type: str = "",
          object_id: str = "", **details) -> None:
    """Записать действие в журнал. Коммит делает вызывающий код вместе с самим действием."""
    db.add(AuditEvent(organization_id=org_id, user_id=user_id, action=action,
                      object_type=object_type, object_id=object_id, details=details))
