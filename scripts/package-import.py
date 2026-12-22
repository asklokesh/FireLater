#!/usr/bin/env python3
"""Assemble an offline FireLater import ZIP from a vendor record export and local source artifacts."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import pathlib
import zipfile


def timestamp(value):
    value = str(value or "").strip()
    if not value:
        raise ValueError("Each history item and attachment requires its original timestamp")
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return dt.replace(tzinfo=dt.tzinfo or timezone.utc).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def text(value):
    if isinstance(value, dict):
        if value.get("type") == "text":
            return value.get("text", "")
        if value.get("type") == "hardBreak":
            return "\n"
        if value.get("type") == "mention":
            return str(value.get("attrs", {}).get("text", ""))
        return "".join(map(text, value.get("content", []))) + ("\n" if value.get("type") in {"paragraph", "heading", "listItem", "codeBlock"} else "")
    return str(value or "")


def person(value):
    if isinstance(value, dict):
        return str(value.get("displayName") or value.get("accountId") or value.get("emailAddress") or "")
    return str(value or "")


def required(value, label):
    if value is None or str(value).strip() == "":
        raise ValueError("Missing " + label)
    return str(value)


def records(obj, key):
    rows = obj.get(key) if isinstance(obj, dict) else obj
    if not isinstance(rows, list):
        raise ValueError("Expected an array of " + key)
    return rows


def page(data, key):
    if isinstance(data, list):
        return data
    rows = records(data, key)
    if data.get("startAt", 0) != 0 or data.get("total", len(rows)) != len(rows) or data.get("isLast") is False:
        raise ValueError("Export all pages of " + key + " before packaging")
    return rows


def package(args):
    root = args.directory.resolve()
    read = lambda name: json.loads((root / name).read_text(encoding="utf-8-sig"))
    record_files = [root / ("records." + ext) for ext in ("csv", "json", "xml") if (root / ("records." + ext)).is_file()]
    if len(record_files) != 1:
        raise ValueError("Include exactly one records.csv, records.json or records.xml")
    record_file = record_files[0]
    manifest = {"version": 1, "sourceSystem": args.source, "entityType": args.entity,
                "records": record_file.name, "history": [], "attachments": []}
    binaries = {}

    def header(parent, key, author, at, internal, raw, restricted=False):
        return {"recordId": required(parent, "parent record ID"), "id": required(key, "item ID"),
                "author": required(person(author), "original author"), "occurredAt": timestamp(at),
                "internal": internal, "restricted": restricted, "sourceData": raw}

    def attachment(info, name, mime, size, filename):
        # Source IDs never become unrestricted filesystem paths.
        path = (root / "files" / filename).resolve()
        if not (root / "files").resolve().is_relative_to(root) or not path.is_relative_to((root / "files").resolve()) or not path.is_file():
            raise ValueError("Missing local attachment for " + info["id"])
        if path.stat().st_size > 50 * 1024 * 1024:
            raise ValueError("Attachment exceeds 50 MiB")
        data = path.read_bytes()
        if size is not None and int(size) != len(data):
            raise ValueError("Exported size differs for " + info["id"])
        member = "files/" + hashlib.sha256(data).hexdigest()
        if member not in binaries and sum(map(len, binaries.values())) + len(data) > 64 * 1024**2:
            raise ValueError('Split attachment data into packages of up to 64 MiB')
        binaries[member] = data
        manifest["attachments"].append(dict(info, filename=required(name, "filename"), mimeType=required(mime, "MIME type"),
                                            path=member, size=len(data), sha256=hashlib.sha256(data).hexdigest()))

    if args.source == "jira" and record_file.suffix == ".json":
        data = read(record_file.name)
        issues = [data] if isinstance(data, dict) and "fields" in data else records(data, "issues")
        for issue in issues:
            parent = issue.get("key") or issue.get("id")
            fields = issue["fields"]
            for log in page(issue.get("changelog", []), "histories"):
                for index, item in enumerate(log["items"]):
                    info = header(parent, str(log["id"]) + "/" + str(index), log.get("author"), log["created"], True,
                                  {"change": {k:v for k,v in log.items() if k != "items"}, "item":item})
                    before = item["fromString"] if item.get("fromString") is not None else item.get("from")
                    after = item["toString"] if item.get("toString") is not None else item.get("to")
                    manifest["history"].append(dict(info, kind="field", field=item["field"], fromValue=before, toValue=after))
            for comment in page(fields.get("comment", []), "comments"):
                visibility = comment.get("jsdPublic")
                for prop in comment.get("properties", []):
                    if prop.get("key") == "sd.public.comment" and isinstance(prop.get("value", {}).get("internal"), bool):
                        visibility = not prop["value"]["internal"]
                restricted = bool(comment.get("visibility")) or visibility is None
                internal = restricted or visibility is False
                info = header(parent, "comment/" + str(comment["id"]), comment.get("author"), comment["created"], internal, comment, restricted)
                manifest["history"].append(dict(info, kind="work_note" if internal else "comment", body=text(comment["body"]).rstrip("\n")))
            for item in fields.get("attachment", []):
                # Jira attachment metadata doesn't communicate JSM comment visibility; preserve private access by default.
                info = header(parent, item["id"], item.get("author"), item["created"], True, item, True)
                attachment(info, item["filename"], item["mimeType"], item.get("size"), str(item["id"]))
    if args.source == "servicenow" and record_file.suffix == ".json":
        data = read(record_file.name)
        rows = records(data, "records" if isinstance(data,dict) and "records" in data else "result")
        by_sysid = {row["sys_id"]: row.get("external_id") or row.get("id") or row.get("number") or row["sys_id"] for row in rows}
        for name, key in [("sys_journal_field.json", "element_id"), ("sys_audit.json", "documentkey"), ("sys_attachment.json", "table_sys_id")]:
            if not (root / name).exists():
                continue
            for item in records(read(name), "result"):
                parent = by_sysid.get(item[key])
                if not parent:
                    raise ValueError("Unknown ServiceNow parent " + item[key])
                internal = name != "sys_journal_field.json" or item.get("element") != "comments"
                info = header(parent, item["sys_id"], item.get("sys_created_by") or item.get("user"), item["sys_created_on"], internal, item,
                              restricted=name=="sys_attachment.json")
                if name == "sys_journal_field.json":
                    manifest["history"].append(dict(info, kind="work_note" if internal else "comment", body=item["value"]))
                elif name == "sys_audit.json":
                    manifest["history"].append(dict(info, kind="field", field=item["fieldname"], fromValue=item.get("oldvalue"), toValue=item.get("newvalue")))
                else:
                    attachment(info, item["file_name"], item["content_type"], item.get("size_bytes"), item["sys_id"])
    if args.source == "bmc_remedy" and (root / "worklog.json").exists():
        for entry in records(read("worklog.json"), "entries"):
            row = entry.get("values", entry)
            parent = row.get("Incident Number") or row.get("Infrastructure Change ID") or row.get("Request Number") or row.get("Service Request ID")
            access = str(row.get("View Access", "")).lower()
            internal = access not in {"public", "external"}
            info = header(parent, row.get("Work Log ID") or row.get("Entry ID") or row.get("Request ID"),
                          row.get("Submitter"), row.get("Submit Date"), internal, row, access not in {"public","external","internal"})
            body = row.get("Detailed Description") or row.get("Detailed Decription") or row.get("Description")
            manifest["history"].append(dict(info,kind="work_note" if internal else "comment",body=required(body,"work-log description")))

    # Portable supplements cover CSV, XML, custom forms, audit exports and remaining vendor fields.
    if (root / "supplements.json").exists():
        supplied = read("supplements.json")
        manifest["history"].extend(supplied.get("history", []))
        for item in supplied.get("attachments", []):
            meta = {key: value for key, value in item.items() if key not in {"file","mimeType","filename","size","sha256"}}
            attachment(meta,item["filename"],item["mimeType"],item.get("size"),item["file"])
            if item.get("sha256") and item["sha256"] != manifest["attachments"][-1]["sha256"]:
                raise ValueError("Supplied attachment digest differs for " + item["id"])
    manifest_data = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode()
    if record_file.stat().st_size > 2*1024**2 or len(manifest_data)>8*1024**2 or record_file.stat().st_size+len(manifest_data)+sum(map(len,binaries.values()))>64*1024**2:
        raise ValueError("Split export into smaller batches before packaging")
    with zipfile.ZipFile(args.output, "x", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.write(record_file, record_file.name)
        archive.writestr("manifest.json",manifest_data)
        for member, data in binaries.items():
            archive.writestr(member,data)
    print(f"Packaged {len(manifest['history'])} history entries and {len(manifest['attachments'])} attachments.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source",choices=("generic_csv","servicenow","jira","bmc_remedy"))
    parser.add_argument("entity",choices=("incident","request","change"))
    parser.add_argument("directory",type=pathlib.Path)
    parser.add_argument("output",type=pathlib.Path)
    try:
        package(parser.parse_args())
    except (ValueError, OSError, KeyError, TypeError) as error:
        parser.exit(2, str(error) + "\n")
