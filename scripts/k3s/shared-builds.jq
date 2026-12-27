def metadata($name): {name:$name, namespace:"astro-servers"};
def source: {name:"build-source", persistentVolumeClaim:{claimName:"astro-game-builds"}};
def scripts: {name:"build-scripts", configMap:{name:$map}};
def installer: {
    name:"install-build", image:$image, command:["/bin/bash"],
    args:["/scripts/prepare.sh","install",$version,$manifest],
    securityContext:{
        runAsUser:1000, runAsGroup:1000, runAsNonRoot:true,
        allowPrivilegeEscalation:false, capabilities:{drop:["ALL"]}
    },
    env:[{name:"HOME",value:"/tmp"}],
    volumeMounts:[
        {name:"build-source",mountPath:"/builds"},
        {name:"build-scripts",mountPath:"/scripts",readOnly:true}
    ]
};
{apiVersion:"v1",kind:"List",items:[
    {apiVersion:"v1",kind:"ConfigMap",metadata:metadata($map),immutable:true,data:$data},
    {apiVersion:"batch/v1",kind:"Job",metadata:metadata($job),spec:{
        parallelism:1, completions:1, backoffLimit:1, activeDeadlineSeconds:3600,
        template:{spec:{
            restartPolicy:"Never",automountServiceAccountToken:false,
            securityContext:{fsGroup:1000,seccompProfile:{type:"RuntimeDefault"}},
            volumes:[source,scripts],containers:[installer]
        }}
    }}
]}
