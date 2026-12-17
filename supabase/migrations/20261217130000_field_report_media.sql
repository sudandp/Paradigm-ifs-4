-- Field report attachments: photos, training documents, training videos
--
-- Until now report photos were saved as base64 text inside field_reports.evidence. The app
-- (services/fieldReportMedia.ts) now uploads them to this private bucket at
--   <user_id>/<yyyy-MM-dd>/<uuid>.<ext>
-- and stores only the path; viewers use short-lived signed URLs.
-- Videos above 6 MB use the resumable (TUS) endpoint.
--
-- NOTE: the bucket limit (200 MB) cannot exceed the project's global storage upload limit
-- (Dashboard -> Storage -> Settings). Raise that too, or large videos are refused.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'field-report-media',
  'field-report-media',
  false,
  209715200, -- 200 MB
  ARRAY[
    'image/jpeg', 'image/png', 'image/webp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp'
  ]
)
ON CONFLICT (id) DO UPDATE
  SET public = EXCLUDED.public,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Who may open another person's report media: their reporting manager, or a role that can
-- review field reports (same roles as the field_reports SELECT policy, plus operations).
CREATE OR REPLACE FUNCTION public.can_view_field_report_media(p_owner uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT p_owner = auth.uid()
    OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_owner AND u.reporting_manager_id = auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = auth.uid()
        AND (lower(u.role_id) IN ('admin', 'super_admin', 'superadmin', 'developer', 'manager', 'management',
                                  'operation_manager', 'operations_manager', 'hr', 'hr_ops')
             OR lower(u.role_id) LIKE '%director%')
    );
$$;

DROP POLICY IF EXISTS field_report_media_insert ON storage.objects;
CREATE POLICY field_report_media_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'field-report-media' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS field_report_media_select ON storage.objects;
CREATE POLICY field_report_media_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'field-report-media'
    AND public.can_view_field_report_media(((storage.foldername(name))[1])::uuid)
  );

-- Owners may remove an attachment they took off a report before submitting it.
DROP POLICY IF EXISTS field_report_media_delete ON storage.objects;
CREATE POLICY field_report_media_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'field-report-media' AND (storage.foldername(name))[1] = auth.uid()::text);

-- To undo (bucket must be emptied first):
--   DROP POLICY IF EXISTS field_report_media_insert ON storage.objects;
--   DROP POLICY IF EXISTS field_report_media_select ON storage.objects;
--   DROP POLICY IF EXISTS field_report_media_delete ON storage.objects;
--   DROP FUNCTION IF EXISTS public.can_view_field_report_media(uuid);
--   DELETE FROM storage.buckets WHERE id = 'field-report-media';
