SELECT id, attempts, locked_at, locked_by, last_error
FROM graphile_worker._private_jobs
ORDER BY id DESC
LIMIT 5;
