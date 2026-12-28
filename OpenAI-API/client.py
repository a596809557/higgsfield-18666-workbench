"""Read-only by default. Pass --create to add one local draft."""
from argparse import ArgumentParser
import os
from pathlib import Path
from openai import OpenAI

parser = ArgumentParser()
modes = parser.add_mutually_exclusive_group()
modes.add_argument("--create", action="store_true", help="create one local draft")
modes.add_argument("--get", metavar="VIDEO_ID", help="read task status once")
modes.add_argument("--download", metavar="VIDEO_ID", help="download a ready video without overwriting")
args = parser.parse_args()
client = OpenAI(api_key=os.environ["HF_LOCAL_API_KEY"],
                base_url="http://127.0.0.1:18667/v1", timeout=30, max_retries=0)

if args.create:
    response = client.chat.completions.create(
        model="muse_video_2_0",
        messages=[{"role": "user", "content": "清晨的湖面，镜头缓慢向前移动。"}],
        extra_body={"seconds": "4", "size": "1280x720"},
    )
    print(response.choices[0].message.content)
    print(response.video_id)
elif args.get or args.download:
    job = client.videos.retrieve(args.get or args.download)
    print(job.id, job.status, job.requires_action, job.content_available)
    if args.download:
        if not job.content_available:
            raise SystemExit("任务还没有可下载文件。官网确认的任务请到官网查看。")
        path = Path(job.id + ".mp4")
        result = client.videos.download_content(job.id, timeout=190)
        with path.open("xb") as out:
            out.write(result.read())
        print(path.resolve())
else:
    print([item.id for item in client.models.list()])
