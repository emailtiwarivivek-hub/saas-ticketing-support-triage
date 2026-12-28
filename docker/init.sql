-- Development-only passwords. Production roles are created by hand with real secrets.
create role support_owner login password 'dev_owner' nosuperuser nobypassrls;
create role support_app login password 'dev_app' nosuperuser nobypassrls;
create role support_system login password 'dev_system' nosuperuser nobypassrls;

-- One database for development, one for browser tests, and one per unit test worker.
create database support owner support_owner;
create database support_e2e owner support_owner;
create database support_test_1 owner support_owner;
create database support_test_2 owner support_owner;
create database support_test_3 owner support_owner;
create database support_test_4 owner support_owner;

\connect support
create schema pgboss authorization support_system;
\connect support_e2e
create schema pgboss authorization support_system;
\connect support_test_1
create schema pgboss authorization support_system;
\connect support_test_2
create schema pgboss authorization support_system;
\connect support_test_3
create schema pgboss authorization support_system;
\connect support_test_4
create schema pgboss authorization support_system;
