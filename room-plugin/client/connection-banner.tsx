import {Icon} from '@getpaseo/plugin/client/react-native';
import {Text,View} from 'react-native';
import {Button,usePalette} from './ui.tsx';
export function ConnectionBanner({onRetry,testID,message}:{onRetry:()=>void;testID?:string;message?:string|null}){
 const p=usePalette();
 const yellow=p.t.dark?{bg:'#312614',border:'#71551e',fg:'#f0c66a'}:{bg:'#fff8e6',border:'#efd08a',fg:'#875900'};
 return <View style={{padding:10,gap:8,borderRadius:8,borderWidth:1,borderColor:yellow.border,backgroundColor:yellow.bg}} testID="connection-banner"><View style={[p.row,{alignItems:'flex-start'}]}><Icon name="WifiOff" size={17} color={yellow.fg}/><Text style={[p.small,{flex:1,color:yellow.fg}]}>{message??'和后台断开了，正在重连…'}</Text><Button business={false} label="重试" kind="ghost" size="sm" onPress={onRetry} testID={testID}/></View></View>;
}
