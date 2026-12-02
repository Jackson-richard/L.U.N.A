"""Background Engine placeholder package (Phase 2+: FCM & scheduled jobs)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="background",
    name="Background Engine",
    status="phase1_placeholder",
    planned_technologies=("Firebase Cloud Messaging", "Android WorkManager", "AlarmManager"),
    description="Orchestrates background sync, reminders, and push wakeups.",
)
