/**
 * Gold Trading Assistant - secure Binance USD-M Futures execution gateway.
 * Deploy as a Cloudflare Worker. Never place Binance secrets in the browser.
 */
const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8",...headers}});
function cors(request,env){
 const origin=request.headers.get("Origin")||"*";
 const allowed=env.ALLOWED_ORIGIN||"*";
 const ok=allowed==="*"||origin===allowed;
 return {"access-control-allow-origin":ok?origin:"null","access-control-allow-methods":"GET,POST,OPTIONS","access-control-allow-headers":"Authorization,Content-Type","access-control-max-age":"86400","vary":"Origin"};
}
async function hmac(secret,message){
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const sig=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(message));
 return [...new Uint8Array(sig)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
async function binance(env,path,params={},method="POST"){
 const base=(env.BINANCE_BASE_URL||"https://fapi.binance.com").replace(/\/$/,"");
 const q=new URLSearchParams();
 for(const [k,v] of Object.entries(params))if(v!==undefined&&v!==null)q.set(k,String(v));
 q.set("recvWindow","5000");q.set("timestamp",String(Date.now()));
 const signature=await hmac(env.BINANCE_API_SECRET,q.toString());
 const url=base+path+"?"+q.toString()+"&signature="+signature;
 const response=await fetch(url,{method,headers:{"X-MBX-APIKEY":env.BINANCE_API_KEY}});
 const data=await response.json().catch(()=>({msg:"Non-JSON Binance response"}));
 if(!response.ok)throw new Error("Binance "+response.status+": "+(data.msg||JSON.stringify(data)));
 return data;
}
function authorized(request,env){
 const token=env.BOT_ACCESS_TOKEN;
 return !!token&&request.headers.get("Authorization")==="Bearer "+token;
}
export default {
 async fetch(request,env){
  const headers=cors(request,env),origin=request.headers.get("Origin")||"*";
  if(env.ALLOWED_ORIGIN&&origin!==env.ALLOWED_ORIGIN)return json({ok:false,error:"Origin not allowed"},403,headers);
  if(request.method==="OPTIONS")return new Response(null,{status:204,headers});
  const url=new URL(request.url);
  if(url.pathname==="/health"&&request.method==="GET"){
   if(!authorized(request,env))return json({ok:false,error:"Unauthorized"},401,headers);
   const configured=!!(env.BINANCE_API_KEY&&env.BINANCE_API_SECRET);
   return json({ok:true,binanceConfigured:configured,ready:configured&&!!env.BOT_ACCESS_TOKEN,market:"XAUUSDT USD-M Futures",mode:(env.BINANCE_BASE_URL||"").includes("testnet")?"testnet":"live"},200,headers);
  }
  if(url.pathname!=="/order"||request.method!=="POST")return json({ok:false,error:"Not found"},404,headers);
  if(!authorized(request,env))return json({ok:false,error:"Unauthorized"},401,headers);
  if(!env.BINANCE_API_KEY||!env.BINANCE_API_SECRET)return json({ok:false,error:"Binance Worker secrets are not configured"},503,headers);
  let body;try{body=await request.json()}catch{return json({ok:false,error:"Invalid JSON"},400,headers)}
  const {symbol,side,quantity,entry,stopPrice,takeProfitPrice,leverage,riskUsd}=body||{};
  if(symbol!=="XAUUSDT")return json({ok:false,error:"Only XAUUSDT Futures is enabled"},400,headers);
  if(!["BUY","SELL"].includes(side))return json({ok:false,error:"Invalid side"},400,headers);
  const nums=[quantity,entry,stopPrice,takeProfitPrice,leverage,riskUsd].map(Number);
  if(nums.some(x=>!Number.isFinite(x)||x<=0))return json({ok:false,error:"All order values must be positive numbers"},400,headers);
  const [qty,ref,sl,tp,lev,risk]=nums;
  if(!Number.isInteger(lev)||lev<1||lev>5)return json({ok:false,error:"Leverage limited to 1x–5x by this Worker"},400,headers);
  const valid=side==="BUY"?(sl<ref&&tp>ref):(sl>ref&&tp<ref);
  if(!valid)return json({ok:false,error:"Stop-loss / take-profit are on the wrong side of the reference entry"},400,headers);
  const maxRisk=Number(env.MAX_RISK_USD||10),maxNotional=Number(env.MAX_NOTIONAL_USD||500);
  if(risk>maxRisk)return json({ok:false,error:"Risk exceeds Worker MAX_RISK_USD ($"+maxRisk+")"},400,headers);
  if(qty*ref>maxNotional)return json({ok:false,error:"Notional exceeds Worker MAX_NOTIONAL_USD ($"+maxNotional+")"},400,headers);
  try{
   const markData=await binance(env,"/fapi/v1/premiumIndex",{symbol},"GET");
   const mark=Number(markData.markPrice),drift=Math.abs(mark-ref)/ref*100,maxDrift=Number(env.MAX_ENTRY_DRIFT_PCT||0.25);
   if(!(mark>0)||drift>maxDrift)return json({ok:false,error:"Price moved "+drift.toFixed(3)+"% from signal; max allowed is "+maxDrift+"%. No order placed."},409,headers);
   await binance(env,"/fapi/v1/leverage",{symbol,leverage:lev});
   const entryOrder=await binance(env,"/fapi/v1/order",{symbol,side,type:"MARKET",quantity:qty,newOrderRespType:"RESULT"});
   const filled=Number(entryOrder.executedQty||entryOrder.origQty||0);
   if(!(filled>0))throw new Error("Entry order returned no executed quantity");
   const exitSide=side==="BUY"?"SELL":"BUY";
   let stopOrder,takeProfitOrder;
   try{
    stopOrder=await binance(env,"/fapi/v1/order",{symbol,side:exitSide,type:"STOP_MARKET",stopPrice:sl,quantity:filled,reduceOnly:"true",workingType:"MARK_PRICE",priceProtect:"TRUE"});
    takeProfitOrder=await binance(env,"/fapi/v1/order",{symbol,side:exitSide,type:"TAKE_PROFIT_MARKET",stopPrice:tp,quantity:filled,reduceOnly:"true",workingType:"MARK_PRICE",priceProtect:"TRUE"});
   }catch(protectionError){
    let closeResult="close attempt failed";
    try{await binance(env,"/fapi/v1/order",{symbol,side:exitSide,type:"MARKET",quantity:filled,reduceOnly:"true",newOrderRespType:"RESULT"});closeResult="entry close submitted";}
    catch(closeError){closeResult="URGENT: unable to place protection or close position: "+closeError.message}
    return json({ok:false,error:"Protective order placement failed. "+protectionError.message+". "+closeResult,entryOrderId:entryOrder.orderId},502,headers);
   }
   return json({ok:true,message:"Market entry and reduce-only protective orders submitted",entryOrderId:entryOrder.orderId,executedQty:filled,stopOrderId:stopOrder.orderId,takeProfitOrderId:takeProfitOrder.orderId,markPrice:mark,priceDriftPct:drift},200,headers);
  }catch(error){return json({ok:false,error:error.message||"Execution failed"},502,headers)}
 }
};
