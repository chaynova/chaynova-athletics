export function createVipLifecycle({
    controller,
    page=globalThis.window,
    document=globalThis.document,
    clock=()=>Math.floor(Date.now()/1000),
    schedule=globalThis.setTimeout.bind(globalThis),
    cancel=globalThis.clearTimeout.bind(globalThis),
    refreshInterval=60000
}){
    if(
        !controller ||
        typeof controller.refresh!=="function" ||
        typeof controller.invalidate!=="function" ||
        typeof controller.snapshot!=="function" ||
        !page ||
        !document ||
        !Number.isSafeInteger(refreshInterval) ||
        refreshInterval<10000 ||
        refreshInterval>300000
    ){
        throw Error("Invalid VIP lifecycle configuration");
    }

    let started=false;
    let timer=null;
    let generation=0;

    function clearTimer(){
        if(timer!==null){
            cancel(timer);
            timer=null;
        }
    }

    function arm(){
        clearTimer();

        if(!started ||
           document.visibilityState==="hidden"){
            return;
        }

        const state=controller.snapshot();

        let delay=refreshInterval;

        if(state.authorized){
            delay=Math.min(
                delay,
                Math.max(
                    1,
                    (state.expires-clock())*1000
                )
            );
        }

        timer=schedule(()=>{
            timer=null;
            controller.snapshot();
            void refresh();
        },delay);
    }

    async function refresh(){
        if(!started ||
           document.visibilityState==="hidden"){
            return controller.snapshot();
        }

        const ticket=generation;

        clearTimer();

        try{
            return await controller.refresh();
        }catch{
            if(started && ticket===generation){
                controller.invalidate();
            }

            return controller.snapshot();
        }finally{
            if(started && ticket===generation){
                arm();
            }
        }
    }

    function onVisible(){
        if(document.visibilityState==="hidden"){
            generation++;
            clearTimer();
            controller.invalidate();
            return;
        }

        void refresh();
    }

    function onOffline(){
        generation++;
        clearTimer();
        controller.invalidate();
    }

    function onPageHide(){
        generation++;
        clearTimer();
        controller.invalidate();
    }

    function onPageShow(){
        void refresh();
    }

    function start(){
        if(started){
            return;
        }

        started=true;
        generation++;

        document.addEventListener(
            "visibilitychange",onVisible
        );

        page.addEventListener("focus",onVisible);
        page.addEventListener("online",onVisible);
        page.addEventListener("offline",onOffline);
        page.addEventListener("pagehide",onPageHide);
        page.addEventListener("pageshow",onPageShow);

        void refresh();
    }

    function stop(){
        started=false;
        generation++;

        clearTimer();

        document.removeEventListener(
            "visibilitychange",onVisible
        );

        page.removeEventListener("focus",onVisible);
        page.removeEventListener("online",onVisible);
        page.removeEventListener("offline",onOffline);
        page.removeEventListener("pagehide",onPageHide);
        page.removeEventListener("pageshow",onPageShow);

        controller.invalidate();
    }

    return Object.freeze({
        start,
        stop,
        refresh
    });
}
