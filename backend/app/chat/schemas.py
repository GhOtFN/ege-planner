from pydantic import BaseModel, Field
from uuid import UUID


class DirectConversationCreate(BaseModel):
    user_id: UUID | None = None
    username: str | None = None


class GroupConversationCreate(BaseModel):
    title: str
    member_ids: list[UUID] = Field(default_factory=list)


class ConversationUpdate(BaseModel):
    title: str


class ContactAliasUpdate(BaseModel):
    alias: str


class ChatMessageCreate(BaseModel):
    content: str = ""
    attachment_ids: list[UUID] = Field(default_factory=list)


class ChatMessageUpdate(BaseModel):
    content: str


class ChatSettingsUpdate(BaseModel):
    settings: dict = Field(default_factory=dict)
