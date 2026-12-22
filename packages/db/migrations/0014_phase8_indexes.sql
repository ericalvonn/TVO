-- 0014: Phase 8 performance pass. Indexes for lookups from a parent record to
-- its children that had none: a case's form answers, a contact's texts, a
-- donor's gifts, payments found by webhooks, a calendar's busy times, and the
-- work behind a studio request. Found by checking every foreign key for an
-- index that starts with it. Columns that only record who did something
-- (created_by and the like) are left out: nothing looks records up by them.

CREATE INDEX submissions_item ON submissions (item_id) WHERE item_id IS NOT NULL;
CREATE INDEX submissions_form ON submissions (form_id, created_at DESC);
CREATE INDEX sms_messages_contact ON sms_messages (contact_id, created_at DESC) WHERE contact_id IS NOT NULL;
CREATE INDEX sms_messages_billing_invoice ON sms_messages (billing_invoice_id) WHERE billing_invoice_id IS NOT NULL;
CREATE INDEX sms_messages_message ON sms_messages (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX recurring_donations_contact ON recurring_donations (contact_id);
CREATE INDEX donations_recurring ON donations (recurring_id) WHERE recurring_id IS NOT NULL;
CREATE INDEX payments_donation ON payments (donation_id) WHERE donation_id IS NOT NULL;
CREATE INDEX payments_billing_invoice ON payments (billing_invoice_id) WHERE billing_invoice_id IS NOT NULL;
CREATE INDEX billing_invoices_subscription ON billing_invoices (subscription_id) WHERE subscription_id IS NOT NULL;
CREATE INDEX calendar_busy_blocks_connection ON calendar_busy_blocks (connection_id);
CREATE INDEX appointments_service ON appointments (service_id);
CREATE INDEX items_pipeline ON items (org_id, pipeline_id);
CREATE INDEX evidence_items_file ON evidence_items (file_id) WHERE file_id IS NOT NULL;
CREATE INDEX portfolio_items_evidence ON portfolio_items (evidence_id);
CREATE INDEX studio_time_entries_request ON studio_time_entries (service_request_id) WHERE service_request_id IS NOT NULL;
CREATE INDEX tasks_service_request ON tasks (service_request_id) WHERE service_request_id IS NOT NULL;
CREATE INDEX applications_service_request ON applications (service_request_id) WHERE service_request_id IS NOT NULL;
CREATE INDEX audit_log_support_session ON audit_log (support_session_id) WHERE support_session_id IS NOT NULL;
CREATE INDEX contacts_merged_into ON contacts (merged_into) WHERE merged_into IS NOT NULL;
CREATE INDEX roadmap_items_diagnostic ON roadmap_items (diagnostic_id) WHERE diagnostic_id IS NOT NULL;
