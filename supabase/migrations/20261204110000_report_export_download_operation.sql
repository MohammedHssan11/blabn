-- Excel downloads on hosted Storage. The Phase 9 read policy on the private report-exports bucket allows
-- only the operation 'object.get_authenticated'. Hosted Storage (v1.100.1, December 2026) labels the same
-- authenticated download 'object.get_authenticated_info' (its legacy name), so every hosted download was
-- refused as "Object not found" while the local Storage image (v1.84) passed. Established on the pilot
-- project with temporary yes/no policies: the app's own rule (report_export_may_read) allowed the file;
-- only the operation name differed.
--
-- The policy now accepts both names of the authenticated download. Signed links (object.sign,
-- object.sign_many), listing and every other operation stay refused, and the live permission check
-- app_private.report_export_may_read is unchanged.

drop policy report_exports_download on storage.objects;
create policy report_exports_download on storage.objects for select to authenticated
  using (bucket_id = 'report-exports'
    and (storage.allow_only_operation('object.get_authenticated')
      or storage.allow_only_operation('object.get_authenticated_info'))
    and app_private.report_export_may_read(name));
