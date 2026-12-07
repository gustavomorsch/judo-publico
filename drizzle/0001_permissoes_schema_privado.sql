-- Revoga acesso público ao schema técnico privado (sem acesso de usuários da aplicação).
REVOKE ALL ON SCHEMA "privado" FROM PUBLIC;
