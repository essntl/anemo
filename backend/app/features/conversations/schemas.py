import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, Field, model_validator

from app.features.runs.schemas import RunTiming
from app.features.tasks.schemas import clean_tags
from app.providers.base import ReasoningEffort

Tags = Annotated[list[str], AfterValidator(clean_tags)]


class ConversationIn(BaseModel):
    title: str | None = Field(None, max_length=200)
    model_id: uuid.UUID | None = None
    # Start the chat in this project: it takes the project's default model and agent
    # profile unless a model is given here.
    project_id: uuid.UUID | None = None
    # Deleted a few minutes after its last message, unless it is kept.
    temporary: bool = False


class ConversationPatch(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=200)
    pinned: bool | None = None
    archived: bool | None = None
    keep_active: bool | None = None
    model_id: uuid.UUID | None = None
    profile_id: uuid.UUID | None = None
    project_id: uuid.UUID | None = None  # null takes it out of its project
    tags: Tags | None = None
    # false keeps a temporary chat. A kept chat cannot be made temporary again.
    temporary: Literal[False] | None = None


class ConversationOut(BaseModel):
    id: uuid.UUID
    title: str
    pinned: bool  # shown as "Favorites"
    archived: bool
    auto_archived_at: datetime | None = None
    keep_active: bool = False
    project_id: uuid.UUID | None = None
    tags: list[str] = []
    branched_from_id: uuid.UUID | None = None
    model_id: uuid.UUID | None
    last_message_at: datetime
    created_at: datetime
    active_run_id: uuid.UUID | None = None
    default_mode: str = "chat"
    profile_id: uuid.UUID | None = None
    automation_id: uuid.UUID | None = None  # set for the conversation of an automation run
    temporary: bool = False
    # A temporary chat is deleted at this time unless something happens in it first.
    expires_at: datetime | None = None
    snippet: str | None = None  # matching text when listed with a search query


class AttachmentSummary(BaseModel):
    id: uuid.UUID
    filename: str
    kind: str
    mime: str
    size: int
    # The workspace file an answer's attachment is a copy of (generate_image), if any.
    path: str | None = None


class ReferenceSummary(BaseModel):
    """Another chat that was attached to a message as context."""

    conversation_id: uuid.UUID
    title: str


class QuestionMark(BaseModel):
    """The agent stopped to ask something: `at` is where in the answer's text (a
    character offset, before the text that came after the answer)."""

    at: int
    question: str
    answer: str | None  # None: left to the agent


class MessageVersion(BaseModel):
    """One answer to the same message; Regenerate adds one."""

    text: str
    reasoning: str | None
    status: str
    error: str | None
    run_id: uuid.UUID | None
    model_label: str | None
    mode: str | None = None
    questions: list[QuestionMark] = []
    # Files the agent attached to this answer (attach_file).
    attachments: list[AttachmentSummary] = []
    timing: RunTiming | None = None  # how long this answer took (None: not known)


class SkillSummary(BaseModel):
    """The skill a user message was started with (shown as a chip before its text)."""

    id: uuid.UUID | None = None
    slug: str
    name: str
    icon: str = "sparkles"


PAGE_MAX_CHARS = 130_000  # ~30k tokens, the extension's limit (it cuts longer pages)


class PageIn(BaseModel):
    """A web page attached to a message by the browser extension: its main content (or a
    selection, a PDF's text, a video transcript). Untrusted: it is wrapped and labelled as
    data for the model (runtime/pages.py) and never becomes part of the message text."""

    url: str = Field(min_length=1, max_length=2000)
    title: str = Field("", max_length=300)
    source: Literal["page", "selection", "pdf", "youtube"] = "page"
    content: str = Field(min_length=1, max_length=PAGE_MAX_CHARS)
    truncated: bool = False


class PageSummary(BaseModel):
    """The page attached to a message, without its content (GET …/page has it)."""

    url: str
    title: str
    source: str
    word_count: int
    truncated: bool


class EventSummary(BaseModel):
    """The event a "wake me" trigger brought into the chat (features/triggers): the
    message is the system's, not the user's, and is shown as an event card."""

    event_type: str
    summary: str
    at: datetime
    coalesced: int = 1
    trigger_id: uuid.UUID | None = None


class PageContentOut(PageSummary):
    content: str


class CompactionSummary(BaseModel):
    """A compaction row (role "compaction"): where the model reads on, and how big the
    context was before and after (estimates). Numbers are None while it is written."""

    kept_from_seq: int | None = None
    tokens_before: int | None = None
    tokens_after: int | None = None
    focus: str | None = None
    auto: bool = False


class MessageOut(BaseModel):
    id: uuid.UUID
    seq: int
    role: str
    text: str
    reasoning: str | None
    status: str
    error: str | None
    run_id: uuid.UUID | None
    model_label: str | None
    created_at: datetime
    attachments: list[AttachmentSummary] = []
    references: list[ReferenceSummary] = []
    page: PageSummary | None = None  # a web page attached by the browser extension
    event: EventSummary | None = None  # a turn an event trigger added (not the user's words)
    skill: SkillSummary | None = None  # user messages started with a /skill
    mode: str | None = None  # "chat" or "agent" for assistant messages
    questions: list[QuestionMark] = []
    # Assistant messages answered more than once: every answer, oldest first (the
    # one above among them, at `version`). Empty when there is only the one.
    versions: list[MessageVersion] = []
    version: int = 0
    # Assistant messages: how long the answer took, from its run. None for user
    # messages and answers without a run (e.g. copied into a branched chat).
    timing: RunTiming | None = None
    compaction: CompactionSummary | None = None  # role "compaction" only


class CompactIn(BaseModel):
    focus: str | None = Field(None, max_length=2000, description="What to keep in detail")


class ContextOut(BaseModel):
    """How big the chat's history is for the model, and when it is compacted."""

    tokens: int  # an estimate (characters / 4)
    compact_at: int
    auto_compact: bool
    # The chat's model is on the Claude subscription: Claude Code compacts it itself.
    compacts_itself: bool


class VersionIn(BaseModel):
    version: int = Field(ge=0)


class TurnIn(BaseModel):
    # May be empty when files are attached: a message can be just a screenshot.
    text: str = Field("", max_length=200_000)
    model_id: uuid.UUID | None = None
    # How hard a model that can reason thinks about this answer (None: the default in
    # Settings > Models).
    reasoning_effort: ReasoningEffort | None = None
    attachment_ids: list[uuid.UUID] = Field(default_factory=list, max_length=10)
    # Other chats to give the model as context for this message.
    reference_ids: list[uuid.UUID] = Field(default_factory=list, max_length=5)
    mode: Literal["chat", "agent"] = "chat"
    # Agent mode: the agent profile to use (None: the default agent). Remembered
    # by the conversation. Ignored in chat mode.
    profile_id: uuid.UUID | None = None
    # A skill to answer this message with (chosen with /name in the message box).
    skill_id: uuid.UUID | None = None
    # A web page attached by the browser extension ("Include this page").
    page: PageIn | None = None

    @model_validator(mode="after")
    def _says_something(self) -> "TurnIn":
        if not self.text.strip() and not self.attachment_ids and self.page is None:
            raise ValueError("Write a message or attach a file")
        return self


class TurnOut(BaseModel):
    run_id: uuid.UUID
    user_message: MessageOut | None
    assistant_message: MessageOut


class CompactOut(BaseModel):
    run_id: uuid.UUID
    message: MessageOut  # the compaction row, being written


class TagCount(BaseModel):
    tag: str
    count: int


BulkAction = Literal[
    "archive",
    "unarchive",
    "favorite",
    "unfavorite",
    "set_project",
    "add_tag",
    "remove_tag",
    "delete",
]


class ChatBulkIn(BaseModel):
    """One change applied to several chats at once."""

    ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    action: BulkAction
    project_id: uuid.UUID | None = None  # for set_project (null: no project)
    tag: str | None = Field(None, max_length=40)  # for add_tag / remove_tag


class ChatBulkOut(BaseModel):
    changed: int


class EditLastIn(BaseModel):
    """Replace the text of the last message you sent and have it answered again."""

    text: str = Field(min_length=1, max_length=200_000)
    model_id: uuid.UUID | None = None
    reasoning_effort: ReasoningEffort | None = None


class BranchIn(BaseModel):
    upto_seq: int = Field(ge=1, description="Copy the messages up to and including this one")


class SavedDocument(BaseModel):
    document_id: uuid.UUID
    path: str
