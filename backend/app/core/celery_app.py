"""Celery app and explicit Redis-backed task queues."""

from celery import Celery
from kombu import Queue

from app.core.config import settings


celery_app = Celery(
    "sahayak",
    broker=settings.redis_url,
    backend=settings.redis_url,
)

celery_app.conf.update(
    task_queues=(
        Queue("urgent", routing_key="urgent", queue_arguments={"x-max-priority": 10}),
        Queue("normal", routing_key="normal", queue_arguments={"x-max-priority": 10}),
    ),
    task_default_queue="normal",
    task_default_routing_key="normal",
    task_default_priority=0,
    imports=("app.tasks",),
    broker_transport_options={"queue_order_strategy": "priority"},
)
