import os

from sqlalchemy import Column, DateTime, Float, Integer, MetaData, String, Table, Text, UniqueConstraint, create_engine

url = os.environ.get("DATABASE_URL", "sqlite:///listings.db")
if url.startswith("postgres://"):  # Render bu formatı verir, SQLAlchemy postgresql:// istəyir
    url = url.replace("postgres://", "postgresql://", 1)

engine = create_engine(url, pool_pre_ping=True)
metadata = MetaData()

listings = Table(
    "listings",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("source", String(50), nullable=False),
    Column("external_id", String(50), nullable=False),
    Column("url", Text, nullable=False),
    Column("title", Text),
    Column("deal", String(20)),  # sale / rent
    Column("price", Float),
    Column("currency", String(10)),
    Column("period", String(10)),  # ay / gün (kirayə üçün)
    Column("rooms", Integer),
    Column("area_m2", Float),
    Column("location", String(200)),
    Column("card_text", Text),
    Column("first_seen", DateTime(timezone=True), nullable=False),
    UniqueConstraint("source", "external_id", name="uq_source_external"),
)


def init_db():
    metadata.create_all(engine)
