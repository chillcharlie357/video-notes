class VideoNotesError(RuntimeError):
    """Base error for user-facing CLI failures."""


class ApiError(VideoNotesError):
    """OpenAI-compatible API request failed."""


class MediaError(VideoNotesError):
    """Media or transcript acquisition failed."""

