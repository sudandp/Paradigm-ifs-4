-- Seed email template and active monthly schedule rule for month-end pending leave reminders to managers

DO $$
DECLARE
  v_template_id UUID;
  v_rule_exists BOOLEAN;
BEGIN
  SELECT id INTO v_template_id
  FROM public.email_templates
  WHERE name = 'Month-End Pending Leave Manager Reminder'
  LIMIT 1;

  IF v_template_id IS NULL THEN
    INSERT INTO public.email_templates (
      name,
      subject_template,
      body_template,
      category,
      variables,
      is_active
    )
    VALUES (
      'Month-End Pending Leave Manager Reminder',
      'Action Required: {pendingCount} Pending Leave Request(s) — Approve or Reject Before 30th',
      '<!DOCTYPE html>
<html>
<body style="font-family:''Inter'',-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;background:#f8fafc;margin:0;padding:24px;color:#0f172a;">
  <div style="max-width:760px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
    <div style="background:#047857;padding:20px 24px;color:#ffffff;">
      <div style="background:#ffffff;padding:8px 12px;border-radius:10px;display:inline-block;margin-bottom:12px;">
        <img src="https://app.paradigmfms.com/paradigm-logo.png" alt="Paradigm Services" style="height:32px;display:block;">
      </div>
      <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;opacity:0.85;">Paradigm IFS — Month-End Action Required</div>
      <h2 style="margin:6px 0 0;font-size:20px;font-weight:700;">Pending Leave Approvals Reminder</h2>
    </div>
    <div style="padding:24px;">
      <p style="font-size:14px;line-height:1.6;margin:0 0 16px;">{greetingMessage}</p>
      <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:12px 16px;margin:0 0 20px;font-size:13px;color:#991b1b;">
        <strong>Important Cutoff Notice:</strong> Please approve or reject all pending leave requests on the Paradigm IFS app on or before the <strong>30th</strong>. Afterwards, approvals will be <strong>locked</strong> and the system will not allow you to approve them.
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:13px;border:1px solid #e2e8f0;">
        <thead>
          <tr style="background:#f1f5f9;text-align:left;color:#475569;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;">
            <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">Employee</th>
            <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">Organisation</th>
            <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">Type</th>
            <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">Dates</th>
            <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">Raised On</th>
            <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">Reason</th>
          </tr>
        </thead>
        <tbody>{table}</tbody>
      </table>
      <div style="margin-top:24px;text-align:center;">
        <a href="https://app.paradigmfms.com/#/hr/leave-management" style="display:inline-block;background:#047857;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 24px;border-radius:10px;">
          Approve / Reject on Paradigm IFS
        </a>
      </div>
      <p style="margin:20px 0 0;font-size:11px;color:#64748b;text-align:center;">Generated on {date} at {generatedTime} IST</p>
    </div>
  </div>
</body>
</html>',
      'alert',
      '[{"key":"managerName","description":"Manager Name"},{"key":"pendingCount","description":"Pending Requests Count"},{"key":"table","description":"Pending Leaves HTML Table"}]'::jsonb,
      true
    )
    RETURNING id INTO v_template_id;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.email_schedule_rules
    WHERE report_type = 'manager_pending_leave_reminder'
  ) INTO v_rule_exists;

  IF NOT v_rule_exists THEN
    INSERT INTO public.email_schedule_rules (
      name,
      template_id,
      trigger_type,
      schedule_config,
      report_type,
      report_format,
      recipient_type,
      recipient_emails,
      is_active
    )
    VALUES (
      'Month-End Pending Leave Reminder to Managers',
      v_template_id,
      'scheduled',
      '{"frequency":"monthly","dayOfMonth":28,"time":"09:30","dateRangeMode":"current_month"}'::jsonb,
      'manager_pending_leave_reminder',
      'html',
      'custom_emails',
      '{}'::text[],
      true
    );
  END IF;
END $$;
