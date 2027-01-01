"""Pure checks shared by the host authority and its admission endpoint."""
import uuid

SAVED = "/astrotux/AstroneerServer/Astro/Saved"
DRIVER = "driver.longhorn.io"
NAMESPACE = "astro-servers"


class Hold(Exception):
    """Missing or conflicting protection. No new admission or authorization."""


def require(condition, reason):
    if not condition:
        raise Hold(reason)


def uid(resource, expected):
    meta = resource["metadata"]
    require(meta["name"] == expected and not meta.get("deletionTimestamp")
            and meta["uid"], "missing, deleting or replaced resource")
    return meta["uid"]


def ready(node):
    return any(c["type"] == "Ready" and c["status"] == "True"
               for c in node["status"]["conditions"])


def pod_identity(sid, pod, owner):
    meta = pod["metadata"]
    require(meta["name"] == sid + "-0" and not meta.get("deletionTimestamp")
            and any(ref["kind"] == "StatefulSet" and ref["apiVersion"] == "apps/v1"
                    and ref["name"] == sid and ref["uid"] == owner and ref.get("controller") is True
                    for ref in meta["ownerReferences"]), "wrong workload owner")
    spec = pod["spec"]
    claims = [(v["name"], v["persistentVolumeClaim"]) for v in spec["volumes"]
              if "persistentVolumeClaim" in v]
    require(len(claims) == 1 and claims[0][0] == "saved"
            and claims[0][1]["claimName"] == "saved-" + sid + "-0"
            and not claims[0][1].get("readOnly"), "wrong saved claim")
    games = [c for c in spec["containers"] if c["name"] == "game"]
    require(len(games) == 1 and any(m["name"] == "saved" and m["mountPath"] == SAVED
            and not m.get("readOnly") for m in games[0]["volumeMounts"]), "wrong saved mount")


def volume(sid, live):
    sts, pvc, pv = live["sts"], live["pvc"], live["pv"]
    claim = "saved-" + sid + "-0"
    sts_uid = uid(sts, sid)
    pvc_uid = uid(pvc, claim)
    pv_uid = uid(pv, pvc["spec"]["volumeName"])
    policy = sts["spec"]["persistentVolumeClaimRetentionPolicy"]
    require(sts["spec"]["replicas"] == 1 and policy["whenScaled"] == "Retain"
            and policy["whenDeleted"] == "Retain", "workload or retention changed")
    templates = [t for t in sts["spec"]["volumeClaimTemplates"] if t["metadata"]["name"] == "saved"]
    require(len(templates) == 1, "missing saved template")
    for resource in (templates[0], pvc, pv):
        require(resource["spec"]["storageClassName"] == "astro-worlds"
                and resource["spec"]["accessModes"] == ["ReadWriteOnce"]
                and resource["spec"].get("volumeMode", "Filesystem") == "Filesystem",
                "wrong storage profile")
    ref = pv["spec"]["claimRef"]
    csi = pv["spec"]["csi"]
    require(pvc["status"]["phase"] == pv["status"]["phase"] == "Bound"
            and ref["namespace"] == NAMESPACE and ref["name"] == claim and ref["uid"] == pvc_uid
            and pv["spec"]["persistentVolumeReclaimPolicy"] == "Retain"
            and csi["driver"] == DRIVER and not csi.get("readOnly")
            and csi["volumeHandle"], "wrong binding")
    uid(live["longhorn"], csi["volumeHandle"])
    return dict(statefulset_uid=sts_uid, pvc_uid=pvc_uid, pv_uid=pv_uid,
                driver=DRIVER, handle=csi["volumeHandle"])


def writer(sid, live, saved):
    pod = live["pod"]
    pod_identity(sid, pod, saved["statefulset_uid"])
    node_name = pod["spec"]["nodeName"]
    node = live["node"]
    require(node_name and ready(node), "writer node unavailable")
    return dict(node_name=node_name, node_uid=uid(node, node_name), pod_uid=uid(pod, sid+"-0"))


def attached_to(attachment, node, pv_name):
    spec = attachment["spec"]
    return (not attachment["metadata"].get("deletionTimestamp")
            and spec["nodeName"] == node and spec["attacher"] == DRIVER
            and spec["source"] == dict(persistentVolumeName=pv_name))


def detached(live):
    lh = live["longhorn"]
    return (not live["attachments"] and lh["status"]["state"] == "detached"
            and lh["status"]["currentNodeID"] == "" and lh["spec"]["nodeID"] == ""
            and not lh["status"].get("pendingNodeID"))


def mounted(live, node):
    attachments = live["attachments"]
    lh = live["longhorn"]
    if not attachments:
        return False
    require(len(attachments) == 1 and attached_to(attachments[0], node,
            live["pv"]["metadata"]["name"]), "conflicting attachment")
    require(lh["spec"]["nodeID"] in ("", node) and lh["status"]["currentNodeID"] in ("", node)
            and not lh["status"].get("pendingNodeID"), "conflicting provider")
    status = live["pod"]["status"]
    return (attachments[0].get("status", {}).get("attached") is True
            and lh["spec"]["nodeID"] == lh["status"]["currentNodeID"] == node
            and lh["status"]["state"] == "attached" and status["phase"] == "Running"
            and any(c["name"] == "game" and c["state"].get("running", {}).get("startedAt")
                    for c in status["containerStatuses"]))


def enrollment(sid, live):
    saved = volume(sid, live)
    current = writer(sid, live, saved)
    require(mounted(live, current["node_name"]), "missing initial mount")
    return dict(volume=saved, writer=current, generation=1)


def propose(sid, old, live, body, standby, node_uid, now):
    require(isinstance(body, dict) and body.keys() == {"attempt", "target", "expected_generation"}
            and type(body["expected_generation"]) is int and body["expected_generation"] == 1,
            "invalid generation")
    attempt = body["attempt"]
    try:
        ident = uuid.UUID(attempt["id"])
    except (KeyError, ValueError, AttributeError, TypeError):
        raise Hold("invalid attempt") from None
    require(ident.int and type(attempt.get("previous_generation")) is int
            and attempt == dict(id=str(ident), server_id=sid, previous=old["writer"],
                                previous_generation=1, volume=old["volume"]), "wrong attempt")
    require(volume(sid, live) == old["volume"] and detached(live), "not the detached volume")
    current = writer(sid, live, old["volume"])
    status = live["pod"]["status"]
    require(current == body["target"] and current["node_name"] == standby
            and current["node_uid"] == node_uid
            and all(old["writer"][key] != value for key, value in current.items())
            and status["phase"] == "Pending"
            and not any("running" in c["state"] for c in status.get("containerStatuses", [])),
            "candidate is not the scheduled pending replacement")
    return dict(generation=2, target=current, effective_at=now)
