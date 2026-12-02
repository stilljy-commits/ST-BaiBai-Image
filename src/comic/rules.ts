export const NAI_INTERACTION_RULE = '动作写成可见姿态：在人物栏用英文短语交代本人正在做什么、身体朝向及必要支撑，不只写抽象动词或情绪。同一动作有多种坐法、方向或接触方式时，写明能区分它们的关键细节；骑马、自行车、摩托车未说明特殊坐法时，采用正常跨坐、双腿分居坐骑或车体两侧、朝行进方向，正文明确侧坐、倒坐等则按正文。主画格内每位骑乘者都明确astride或正文指定的坐姿，不能仅写sitting或seated。镜头侧拍不等于人物侧坐。有明确互动时，双方各写自己的姿态、相对位置与必要接触点，公共描述写共享对象和核心事件；区分并排同向、相对而坐、从身后接触，共用坐骑或座位须明确同一对象及前后位置。只补决定动作的可见细节，不推算关节角度，不臆造左右手。存在可靠NAI动作标签时，在双方人物栏配对使用source# / target# / mutual#；例如单向拥抱对应source#hug与target#hug，双方相互拥抱才都用mutual#hug，仍须保留自然语言姿态。';

const wardrobeUsage = '同一穿搭不用重写。先定画格，再用outfitView（V1用@outfit_view）照抄档案中的入镜短语；全身且无遮挡可省略该字段，明确不见衣物填空串。裁切或遮挡不改档。只换一件时，首次发生变化的画格用wardrobePatch（V1用@wardrobe_patch）如{"high heels":"black flats"}，原短语照抄，删除用null。新增单品或无法准确对应时用完整wardrobe，其余不变项照抄。换装前的格仍用旧衣；卷袖等实际穿法随剧情持续。旧outfit仍可描述单图，空串仅表示当格不补默认衣物。';
const fastWardrobeUsage = '整套换装才重写wardrobe，换一件用wardrobePatch，新增时其余原样保留。临时穿脱、解扣和破损用人物wear（V1用@wear），键填档案中的衣物编号，新单品用完整短语。如{"red wool coat":{"off":true}}。off:true/false是脱下/穿回，fit是穿法，condition是状况（简短英文），字段写null恢复正常。只报首次变化的格，穿回原件不重写衣物。outfitView只列当格可见的衣物原短语，无可见衣物用空串；裁切不改档。不在人物tag重复衣物词。';
const wardrobeExample = '用逗号分隔可独立取用的衣物短语或局部短句。示例：fitted white matte stretch turtleneck, long sleeves, vertical and diagonal seams on the white top, split black shoulder straps, the straps curve around the outer bust and attach to the sides of the black underbust corset, fitted black underbust corset from the lower ribs to below the natural waist, high-waisted black ultra-thin tight stretch yoga pants, high heels。';

/** Shared concise contract for all three analysis modes. No additional model
 * pass, visible checklist, exhaustive pairwise comparison or reasoning report. */
export const COMIC_VISUAL_RULES=`【共同画面约束｜直接落实，不输出检查报告】
只用画面讲故事。对白情绪用动作与表情表达，省略文字、气泡、旁白和拟音。
连续场景沿用光源、明暗与色调，只在正文写明转场、时间或光源变化时更新；人物固有颜色与环境光分开。
每格只定格一个时刻；先后动作择关键瞬间或拆格。站、坐、躺应有合理支撑；持物、接触和衣着状态按正文延续。手臂等部位的主动作与伴随动作冲突时保留主动作，把伴随项写成状态或拆格，仅在消除歧义时指定左右手。遮挡与裁切按可见范围处理；接触或换装时写清衣物仍归谁、遮到哪里，避免肢体或服饰串人。
${NAI_INTERACTION_RULE}
同格存在明确互动时，用现有images[].interactions记录双方关系：panel照抄该格位置句，source/target照抄人物名；sourcePose/targetPose各写本人的完整英文姿态，按需要包含相对朝向、支撑与接触点。不能只填一方、只填动作词，或用另一方的表情代替姿态。两段会合入人物提示词；相同姿态和动作只写在这里，人物tag保留外貌、表情与未覆盖动作。同格多组互动分别记录；独立动作或跨格人物不创建关系。action有可靠对应词就必须填，例如拥抱用hug；仅无合适词才省略；mutual:true仅表示双方相互做同一动作。不输出另份动作分析报告。
fandom只表示人物本人身份，同人默认保留原作辨识，原创按固定库保留外貌；不为建档重做原作外貌与穿搭。正文明确改设或换装优先。cosplay是临时穿着，不把被cos的角色写入本人的fandom或永久changes；保留本人脸和体型，假发、美瞳等只按正文临时改变。
【cosplay来源完整性｜优先于精简】每张图中每位cosplay穿着者的首次入镜都必须单列cosplay:{character:被cos角色的可靠英文名,work:所属作品英文名,costume:已明确的服装/皮肤版本}。正文或资料已明确的作品和角色必须保留，不能因为此前提过、未换装、关闭nl或追求简短而省略；同图后续画格沿用本图来源。仅确实无法可靠确定的作品或版本才省略，不编造。程序已确认表用于照抄完整字段，不是少写许可。结束cosplay明确写cosplay:null，换对象或版本从生效位置更新。不输出考据或检查报告。
兼容旧写法时必须给完整英文来源短句，例如“cosplay, wearing 被cos角色's 明确版本 outfit from 作品.”，不能只写“角色名 costume”“角色名 cosplay”这类无作品的缩写。最终每个可见衣着人物的NAI提示词都要有完整已知来源和镜头内可见衣饰；特写裁切不表示结束cosplay。
衣着只归本人，不进公共画面栏。首次建档或整套换装时，wardrobe（V1用@wardrobe）从内到外逐件写全已知衣着。每件先写衣类和版型，再写正文明确的领肩、袖型、衣长腰线、下摆裤脚、固定方式、颜色、材质和设计细节。连身衣保持一件，配件跟所属衣物走。特殊覆盖、叠穿或连接用短英文句写清；束带要写起点、路径和接点。自然褶皱不算接缝，超薄或反光不等于透明。未知背面、内层和颜色留空。
${wardrobeExample}
${wardrobeUsage}
先按核心动作确定本格景别；页/格与人物描述不无故叠加medium shot、full body等互斥要求。局部特写保留明确部位，不强塞全身、鞋靴或画外细节；不同人物因身高、遮挡产生的合理裁切可以不同。未入镜的脸不写眼神和表情；不为展示服装而改变核心事件取景。
每格用唯一且一致的位置短句；页描述和该格人物复用同一句。主格由事件决定，位置不固定在末尾或下方；经典四格保留四格，其余自然选择格数。
同格人物条目与画面左右顺序一致，挨近或接触时用简短相对位置说明归属，不为防串强行分开人物。每人明确自己的可见衣着，不能让一人留空而借用旁人的服装。
negative是逐人物可选排除词：同格多人尤其贴近时，优先写少量确有串位风险、与本人当前外观互斥的具体发型、衣物或饰物；共享衣物、可合理叠穿的衣物、本人正确特征和泛化颜色不排除，不输出逐人比较过程。没有可靠项省略。逐人物正面衣着先写明确，负面词不替代正面词。`;

export const FAST_COMIC_VISUAL_RULES=COMIC_VISUAL_RULES
  .replace(wardrobeExample,'每件用一个完整短语，件与件用逗号，单件细节用with等串起。如 fitted white matte turtleneck with long sleeves and diagonal seams, red wool coat with brass buttons, black ankle boots。')
  .replace(wardrobeUsage,fastWardrobeUsage);
