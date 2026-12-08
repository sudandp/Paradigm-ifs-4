-- Update Month-End Pending Leave Manager Reminder template to include Paradigm logo and Organisation column

UPDATE public.email_templates
SET body_template = '<!DOCTYPE html>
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
</html>'
WHERE name = 'Month-End Pending Leave Manager Reminder';
