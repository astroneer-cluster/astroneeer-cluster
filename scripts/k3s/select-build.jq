def require($condition; $message): if $condition then . else error($message) end;
def gameRoot: "/astrotux/AstroneerServer";
def launcher: "/usr/local/bin/astro-game-launcher";
def start: ["start","-c","/config/launcher.toml"];
def managed:
    "cp /config/launcher.toml /astrotux/launcher.toml\nif [ -x \(launcher) ]; then exec \(launcher) serve; fi\nexec /entrypoint.sh";
def cache: {name:"build-cache",hostPath:{path:"/var/lib/astroneer/build-cache",type:"Directory"}};
def reserved: .name == "build-cache" or .name == "build-source" or .name == "build-scripts";
def prepared($installer):
    . + {
        command:[launcher], args:start,
        volumeMounts:([
            {name:"build-cache",mountPath:gameRoot,subPath:$key,readOnly:true},
            {name:"build-scripts",mountPath:"/config",readOnly:true}
        ] + [.volumeMounts[] | select(reserved or .name == "playit-game-config" | not)])
    };
def prepare($installer):
    $installer | .name = "prepare-build" | .args[1] = "cache" |
    .volumeMounts[0].readOnly = true |
    .volumeMounts += [{name:"build-cache",mountPath:"/cache"}];

$plan.items[1].spec.template.spec as $job |
$job.containers[0] as $installer |
.metadata as $m | .spec as $s | $s.template.spec as $pod |
require(.kind == "StatefulSet" and $m.name == $server and $m.namespace == "astro-servers"
    and $m.resourceVersion and ($m.deletionTimestamp | not)
    and ($m.ownerReferences // [] | length == 0)
    and $m.labels["app.kubernetes.io/name"] == "astroneer-game"
    and ([$m.labels, $s.template.metadata.labels, $s.selector.matchLabels] |
        all(. // {} | keys | all(contains("registration") | not)))
    and $pod.automountServiceAccountToken == false;
    "expected an unowned static game StatefulSet") |
require($s.replicas == 0 and ($s.ordinals.start // 0) == 0
    and $s.persistentVolumeClaimRetentionPolicy.whenScaled == "Retain"
    and $s.persistentVolumeClaimRetentionPolicy.whenDeleted == "Retain"
    and ($s.volumeClaimTemplates | any(.metadata.name == "saved"));
    "stop the server and verify world retention") |
[$pod.containers[] | select(.name == "game")] as $games |
require(($games | length) == 1 and ($pod.containers | any(.name == "checker"));
    "expected one game and a checker") |
$games[0] as $game |
require(($game.volumeMounts | any(.name == "saved" and .mountPath == (gameRoot + "/Astro/Saved")
    and .subPath == "world" and .readOnly != true)) and
    ($pod.containers | map(select(.name != "game")) | all(.volumeMounts | all(reserved | not)));
    "unexpected world or build mounts") |
require($game.image == $installer.image
    and (($game.command == null and $game.args == null)
    or ($game.command == [launcher] and $game.args == start)
    or ($game.command == ["/bin/bash","-ec"] and ($game.args | length == 1)
        and ($game.args[0] | rtrimstr("\n")) == managed));
    "use the pinned Rust game image and supported startup command first") |
($pod.initContainers // []) as $init |
require(($init | map(select(.name != "prepare-build")) | all(.volumeMounts // [] | all(reserved | not)))
    and ([$init[] | select(.name == "prepare-build")] | length <= 1)
    and (if $game.args == start then
        ($init | any(.name == "prepare-build" and .image == $installer.image and
            .command == ["/bin/bash"] and .args[:2] == ["/scripts/prepare.sh","cache"]))
        and ($pod.volumes | any(. == cache))
    else
        ($init | all(.name != "prepare-build")) and ($pod.volumes | all(reserved | not))
        and ($game.volumeMounts | all(reserved | not))
    end);
    "conflicting build resources") |
[
    {op:"test",path:"/metadata/resourceVersion",value:$m.resourceVersion},
    {op:"replace",path:"/spec/template/spec/containers",value:(
        $pod.containers | map(if .name == "game" then prepared($installer) else . end))},
    {op:"add",path:"/spec/template/spec/initContainers",value:(
        [$init[] | select(.name == "restrict-egress")] + [prepare($installer)] +
        [$init[] | select(.name != "prepare-build" and .name != "restrict-egress")])},
    {op:"add",path:"/spec/template/spec/volumes",value:(
        [$pod.volumes[] | select(reserved | not)] +
        ($job.volumes | map(if .name == "build-source" then .persistentVolumeClaim.readOnly = true else . end)) +
        [cache])}
]
