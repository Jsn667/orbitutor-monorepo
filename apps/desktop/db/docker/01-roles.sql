-- Roles for the Docker Postgres in docker-compose.hosted.yml. Mirrors
-- scripts/hosted-db.mjs (the Docker-free cluster): same roles, same dev
-- passwords, same grants. Runs once, when the volume is first initialized.
CREATE ROLE orbitutor_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD 'orbitutor_owner_dev';
CREATE ROLE orbitutor_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD 'orbitutor_app_dev';
CREATE DATABASE orbitutor OWNER orbitutor_owner;
\connect orbitutor
REVOKE ALL ON DATABASE orbitutor FROM PUBLIC;
GRANT CONNECT ON DATABASE orbitutor TO orbitutor_app;
GRANT USAGE ON SCHEMA public TO orbitutor_app;
ALTER DEFAULT PRIVILEGES FOR ROLE orbitutor_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO orbitutor_app;
ALTER DEFAULT PRIVILEGES FOR ROLE orbitutor_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO orbitutor_app;
