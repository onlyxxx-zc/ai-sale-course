from sqlalchemy import Boolean, Column, Integer, String

from .database import Base


class QuizScene(Base):
    __tablename__ = "quiz_scenes"

    id = Column(String(50), primary_key=True)
    label = Column(String(40), nullable=False, unique=True)
    group = Column(String(40), nullable=False)
    description = Column(String(300), nullable=False, default="")
    weight = Column(Integer, nullable=False, default=1)
    enabled = Column(Boolean, nullable=False, default=False)
