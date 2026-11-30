ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_type_known";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_known";--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_type_known" CHECK ("notification_preferences"."type" in (
        'request_created',
        'request_status_changed',
        'request_comment',
        'work_order_assigned',
        'work_order_status_changed',
        'work_order_reminder',
        'request_resolution_reminder',
        'sla_breached'
      ));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_known" CHECK ("notifications"."type" in (
        'request_created',
        'request_status_changed',
        'request_comment',
        'work_order_assigned',
        'work_order_status_changed',
        'work_order_reminder',
        'request_resolution_reminder',
        'sla_breached'
      ));