from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str
    autotask_api_integration_code: str
    autotask_username: str
    autotask_secret: str
    business_tz: str = "America/Chicago"
    excluded_queues: str = "Internal,Sales/Projects"

    # Microsoft Graph Email
    graph_tenant_id: str = ""
    graph_client_id: str = ""
    graph_client_secret: str = ""
    graph_sender_email: str = ""
    daily_digest_recipients: str = ""
    scorecard_recipients: str = ""
    dashboard_base_url: str = "http://localhost:3000"

    @property
    def excluded_queue_list(self) -> list[str]:
        return [q.strip().lower() for q in self.excluded_queues.split(",") if q.strip()]

    @property
    def daily_recipient_list(self) -> list[str]:
        return [e.strip() for e in self.daily_digest_recipients.split(",") if e.strip()]

    @property
    def scorecard_recipient_list(self) -> list[str]:
        return [e.strip() for e in self.scorecard_recipients.split(",") if e.strip()]


settings = Settings()
